const os = require("os");
const path = require("path");
const v8 = require("v8");
const { execFileSync } = require("child_process");
const mongoose = require("mongoose");
const User = require("../models/userModel");
const Student = require("../models/studentModel");
const Halaqa = require("../models/halaqaModel");
const HalaqaReport = require("../models/halaqaReportModel");
const Subscription = require("../models/subscriptionModel");
const Payment = require("../models/paymentModel");
const catchAsync = require("../utils/catchAsync");
const { version } = require("../package.json");

const STARTED_AT = new Date();
const DB_STATES = ["disconnected", "connected", "connecting", "disconnecting"];

// الكوميت اللي شغال على السيرفر (السيرفر بيعمل git reset على main في كل نشر)
const readCommit = () => {
  try {
    const output = execFileSync("git", ["log", "-1", "--format=%H%n%s%n%cI"], {
      cwd: path.join(__dirname, ".."),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim().split("\n");
    return { hash: output[0], shortHash: output[0].slice(0, 7), message: output[1], date: output[2] };
  } catch {
    return null;
  }
};
const COMMIT = readCommit();

const mb = (bytes) => Math.round((bytes / 1024 / 1024) * 10) / 10;

async function databaseStatus() {
  const connection = mongoose.connection;
  const state = DB_STATES[connection.readyState] || "unknown";
  if (state !== "connected") return { state, ok: false, pingMs: null, counts: null };

  const started = process.hrtime.bigint();
  await connection.db.admin().ping();
  const pingMs = Number(process.hrtime.bigint() - started) / 1e6;

  const [users, parents, teachers, students, halaqas, reports, subscriptions, payments] = await Promise.all([
    User.estimatedDocumentCount(),
    User.countDocuments({ role: "parent" }),
    User.countDocuments({ role: "teacher" }),
    Student.estimatedDocumentCount(),
    Halaqa.estimatedDocumentCount(),
    HalaqaReport.estimatedDocumentCount(),
    Subscription.estimatedDocumentCount(),
    Payment.estimatedDocumentCount(),
  ]);

  return {
    state,
    ok: true,
    name: connection.name,
    pingMs: Math.round(pingMs * 10) / 10,
    counts: { users, parents, teachers, students, halaqas, reports, subscriptions, payments },
  };
}

// GET /api/admin/system — حالة الخادم وقاعدة البيانات (للإدارة فقط)
exports.getSystemStatus = catchAsync(async (req, res) => {
  const started = process.hrtime.bigint();
  let database;
  try {
    database = await databaseStatus();
  } catch (error) {
    database = { state: "error", ok: false, pingMs: null, counts: null, error: error.message };
  }

  const memory = process.memoryUsage();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const checks = [
    { key: "api", label: "خادم الـAPI", ok: true },
    { key: "database", label: "قاعدة البيانات", ok: database.ok },
    { key: "jwt", label: "إعدادات الجلسات", ok: Boolean(process.env.JWT_SECRET && process.env.JWT_REFRESH_SECRET) },
    { key: "memory", label: "ذاكرة السيرفر", ok: freeMem / totalMem > 0.05 },
  ];

  res.json({
    success: true,
    data: {
      status: checks.every((check) => check.ok) ? "ok" : "degraded",
      checks,
      server: {
        version,
        commit: COMMIT,
        environment: process.env.NODE_ENV || "development",
        node: process.version,
        pm2: process.env.pm_id !== undefined ? { name: process.env.name || null, id: Number(process.env.pm_id) } : null,
        startedAt: STARTED_AT,
        uptimeSeconds: Math.round(process.uptime()),
      },
      memory: {
        rssMb: mb(memory.rss),
        heapUsedMb: mb(memory.heapUsed),
        heapTotalMb: mb(memory.heapTotal),
        // الحد الحقيقي لنمو الذاكرة؛ heapTotal هو المحجوز الآن فقط ويكبر تلقائيًا
        heapLimitMb: mb(Math.min(v8.getHeapStatistics().heap_size_limit, os.totalmem())),
      },
      system: {
        platform: `${os.type()} ${os.release()}`,
        cpus: os.cpus().length,
        loadAverage: os.loadavg().map((value) => Math.round(value * 100) / 100),
        totalMemMb: mb(totalMem),
        freeMemMb: mb(freeMem),
        uptimeSeconds: Math.round(os.uptime()),
      },
      database,
      generatedAt: new Date(),
      processingMs: Math.round((Number(process.hrtime.bigint() - started) / 1e6) * 10) / 10,
    },
  });
});
