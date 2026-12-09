// تشغيل المهام بقفل في MongoDB + تسجيل كل تشغيل. مستخدم من الـScheduler ومن السكربتات اليدوية.
const os = require("os");
const crypto = require("crypto");
const JobLock = require("../models/jobLockModel");
const JobRun = require("../models/jobRunModel");

const HOLDER = `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString("hex")}`;

async function acquire(name, ttlMs) {
  const now = new Date();
  try {
    const lock = await JobLock.findOneAndUpdate(
      { name, $or: [{ expiresAt: { $lt: now } }, { holder: HOLDER }] },
      { name, holder: HOLDER, expiresAt: new Date(now.getTime() + ttlMs) },
      { upsert: true, returnDocument: "after" },
    );
    return lock?.holder === HOLDER;
  } catch (error) {
    if (error?.code === 11000) return false; // نسخة أخرى تحمل القفل
    throw error;
  }
}

const release = (name) => JobLock.deleteOne({ name, holder: HOLDER });

// يشغّل fn بقفل؛ يرجع { ran, status, summary }
async function runLocked(name, fn, { ttlMs = 10 * 60 * 1000, day = null, attempt = 1 } = {}) {
  if (!(await acquire(name, ttlMs))) return { ran: false, status: "locked" };
  const startedAt = new Date();
  try {
    const summary = await fn();
    await JobRun.create({ name, day, status: "ok", attempt, startedAt, finishedAt: new Date(), summary });
    return { ran: true, status: "ok", summary };
  } catch (error) {
    await JobRun.create({ name, day, status: "failed", attempt, startedAt, finishedAt: new Date(), error: String(error.message).slice(0, 500) }).catch(() => {});
    console.error(`[job] ${name} failed: ${error.message}`);
    return { ran: true, status: "failed", error: error.message };
  } finally {
    await release(name).catch(() => {});
  }
}

module.exports = { acquire, release, runLocked, HOLDER };
