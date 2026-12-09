// طابور فحص المرفقات بعد الرفع. الملف لا يُعرض ولا يُنزّل إلا بعد scanStatus=clean.
// المصاب يُحذف من القرص فورًا (السجل يبقى). الفشل يُعاد لاحقًا (حتى MAX_ATTEMPTS) ولا يعني السلامة.
const Attachment = require("../models/attachmentModel");
const Member = require("../models/conversationMemberModel");
const storage = require("./chatStorage");
const { scanBuffer } = require("./virusScan");
const events = require("./chatEvents");

const MAX_ATTEMPTS = 5;
const CONCURRENCY = 2;
const queue = [];
const queued = new Set();
let running = 0;

async function announce(attachment) {
  // إعادة القراءة: المرفق غالبًا رُبط برسالة أثناء الفحص (بعد أن بدأ)
  const current = await Attachment.findById(attachment._id).select("message").lean();
  const message = current?.message || attachment.message;
  const data = { conversationId: attachment.conversation, attachmentId: attachment._id, scanStatus: attachment.scanStatus, messageId: message };
  if (message) {
    const members = await Member.find({ conversation: attachment.conversation, active: true }).select("user").lean();
    events.publish(members.map((m) => m.user), "attachment", data);
  } else {
    events.publish([attachment.uploader], "attachment", data);
  }
}

async function scanOne(id) {
  const attachment = await Attachment.findById(id);
  if (!attachment || attachment.purgedAt || attachment.scanStatus === "clean" || attachment.scanStatus === "infected") return null;
  if ((attachment.scanAttempts || 0) >= MAX_ATTEMPTS) return attachment;
  let outcome;
  try {
    const buffer = await storage.readBuffer(attachment.storageKey);
    outcome = await scanBuffer(buffer);
  } catch (error) {
    outcome = { status: "failed", result: `read: ${error.code || error.message}`.slice(0, 180), engine: null };
  }
  attachment.scanStatus = outcome.status;
  attachment.scanResult = outcome.result;
  attachment.scanEngine = outcome.engine;
  attachment.scannedAt = new Date();
  attachment.scanAttempts = (attachment.scanAttempts || 0) + 1;
  if (outcome.status === "infected") {
    await storage.remove(attachment.storageKey).catch(() => {});
    attachment.purgedAt = new Date();
    attachment.purgeReason = "infected";
  }
  await attachment.save();
  // سجل الفحص (بدون اسم الملف أو أي بيانات شخصية)
  console.log(`[scan] attachment=${attachment._id} kind=${attachment.kind} status=${outcome.status} attempt=${attachment.scanAttempts} result=${outcome.result}`);
  await announce(attachment).catch(() => {});
  return attachment;
}

function pump() {
  while (running < CONCURRENCY && queue.length) {
    const id = queue.shift();
    running += 1;
    scanOne(id)
      .catch((error) => console.error(`[scan] ${id} error: ${error.message}`))
      .finally(() => { running -= 1; queued.delete(id); pump(); });
  }
}

function enqueue(id) {
  const key = String(id);
  if (queued.has(key)) return;
  queued.add(key);
  queue.push(key);
  pump();
}

// لمهمة الجدولة: المرفقات التي لم تُفحص بعد أو فشل فحصها (والأقدم من Phase 05 بدون حالة)
async function retryPending({ limit = 200 } = {}) {
  const candidates = await Attachment.find({
    purgedAt: null,
    $or: [{ scanStatus: { $in: ["pending", "failed"] } }, { scanStatus: { $exists: false } }],
    // $not يطابق أيضًا المرفقات الأقدم التي لا تحمل الحقل أصلًا
    scanAttempts: { $not: { $gte: MAX_ATTEMPTS } },
    createdAt: { $lt: new Date(Date.now() - 20 * 1000) },
  }).select("_id").sort({ createdAt: 1 }).limit(limit).lean();
  candidates.forEach((item) => enqueue(item._id));
  return candidates.length;
}

const idle = () => new Promise((resolve) => {
  const check = () => (running === 0 && !queue.length ? resolve() : setTimeout(check, 20));
  check();
});

module.exports = { enqueue, scanOne, retryPending, idle, MAX_ATTEMPTS };
