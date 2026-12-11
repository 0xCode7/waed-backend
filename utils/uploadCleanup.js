// تنظيف آمن لمجلد المرفقات:
//  1) مرفقات رُفعت ولم تُرسل خلال UNSENT_HOURS (ليست قيد الفحص) → يُحذف الملف ويُعلّم السجل purgedAt (السجل يبقى)
//  2) ملفات يتيمة على القرص بلا أي سجل (utils/storageOwners) وأقدم من ORPHAN_HOURS → تُحذف
//  3) ملفات مؤقتة .tmp-* من رفع غير مكتمل أقدم من TEMP_MINUTES → تُحذف
// قبل أي حذف: تحقق مزدوج من عدم وجود رسالة تشير للمرفق. dry-run يرجع الخطة فقط.
const Attachment = require("../models/attachmentModel");
const Message = require("../models/messageModel");
const storage = require("./chatStorage");
const { knownKeys, isKnown } = require("./storageOwners");

const hours = (name, fallback) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : fallback);
const config = () => ({
  unsentHours: hours("CLEANUP_UNSENT_HOURS", 24),
  orphanHours: hours("CLEANUP_ORPHAN_HOURS", 24),
  tempMinutes: hours("CLEANUP_TEMP_MINUTES", 60),
});

async function plan(now = Date.now()) {
  const cfg = config();
  const unsent = await Attachment.find({
    message: null, purgedAt: null,
    createdAt: { $lt: new Date(now - cfg.unsentHours * 3600 * 1000) },
    scanStatus: { $ne: "pending" },
  }).select("_id storageKey scanStatus createdAt").lean();
  // تحقق مزدوج: أي مرفق تشير إليه رسالة لا يُحذف أبدًا
  const referenced = new Set((await Message.find({ attachment: { $in: unsent.map((a) => a._id) } }).select("attachment").lean()).map((m) => String(m.attachment)));
  const unsentSafe = unsent.filter((a) => !referenced.has(String(a._id)));

  const files = await storage.listFiles();
  const keys = files.filter((f) => f.key).map((f) => f.key);
  // يتيم = لا يشير إليه أي موديل يخزن ملفات (المحادثات، الموقع العام، المبادرات)
  const known = await knownKeys(keys);
  const orphans = files.filter((f) => f.key && !known.has(f.key) && f.mtimeMs < now - cfg.orphanHours * 3600 * 1000);
  const temps = files.filter((f) => f.temp && f.mtimeMs < now - cfg.tempMinutes * 60 * 1000);
  return { config: cfg, unsent: unsentSafe, skippedReferenced: unsent.length - unsentSafe.length, orphans, temps };
}

async function run({ apply = false, now = Date.now() } = {}) {
  const p = await plan(now);
  const summary = {
    mode: apply ? "apply" : "dry-run",
    unsent: p.unsent.length, orphans: p.orphans.length, temps: p.temps.length,
    skippedReferenced: p.skippedReferenced,
    bytes: [...p.orphans, ...p.temps].reduce((sum, f) => sum + f.size, 0),
    removed: 0,
  };
  if (!apply) return { ...summary, plan: { unsent: p.unsent.map((a) => String(a._id)), orphans: p.orphans.map((f) => f.key), temps: p.temps.length } };
  for (const item of p.unsent) {
    // إعادة التحقق لحظة الحذف (قد يُرسل المرفق بين الخطة والتنفيذ)
    const fresh = await Attachment.findOneAndUpdate(
      { _id: item._id, message: null, purgedAt: null },
      { purgedAt: new Date(), purgeReason: "unsent" },
      { returnDocument: "after" },
    );
    if (!fresh || (await Message.exists({ attachment: item._id }))) continue;
    await storage.remove(fresh.storageKey).catch(() => {});
    summary.removed += 1;
  }
  for (const file of [...p.orphans, ...p.temps]) {
    if (file.key && (await isKnown(file.key))) continue;
    await storage.removePath(file.path).catch(() => {});
    summary.removed += 1;
  }
  return summary;
}

module.exports = { plan, run, config };
