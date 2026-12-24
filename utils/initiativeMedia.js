// صيانة وسائط إثبات المبادرات: الحذف بعد مدة الاحتفاظ، وإعادة الفحص للملفات التي تعذر فحصها.
// السجلات تبقى دائمًا (purgedAt)؛ الملف وحده يُحذف من القرص.
const { Initiative, InitiativeMedia, InitiativeEntry } = require("../models/initiativeModel");
const storage = require("./chatStorage");
const { scanBuffer } = require("./virusScan");
const clock = require("./clock");

const MAX_SCAN_ATTEMPTS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

async function purgeOne(media, reason) {
  const fresh = await InitiativeMedia.findOneAndUpdate(
    { _id: media._id, purgedAt: null },
    { purgedAt: clock.now(), purgeReason: reason },
    { returnDocument: "after" },
  );
  if (!fresh) return false;
  if (storage.enabled()) await storage.remove(fresh.storageKey).catch(() => {});
  return true;
}

// حذف ملفات الإثبات الأقدم من mediaRetentionDays لكل مبادرة
async function purgeExpiredMedia() {
  const initiatives = await Initiative.find().select("mediaRetentionDays").lean();
  let removed = 0;
  for (const initiative of initiatives) {
    const cutoff = new Date(clock.now().getTime() - (initiative.mediaRetentionDays || 14) * DAY_MS);
    const expired = await InitiativeMedia.find({ initiative: initiative._id, purgedAt: null, createdAt: { $lt: cutoff } }).select("_id").lean();
    for (const media of expired) if (await purgeOne(media, "retention")) removed += 1;
  }
  return { removed };
}

// فحص ملف واحد وتحديث حالته (المصاب يُحذف فورًا ويُعلَّم على المشاركة)
async function scanMedia(media, buffer) {
  let outcome;
  try {
    outcome = await scanBuffer(buffer || await storage.readBuffer(media.storageKey));
  } catch (error) {
    outcome = { status: "failed", result: `read: ${error.code || error.message}`.slice(0, 180) };
  }
  await InitiativeMedia.updateOne({ _id: media._id }, { scanStatus: outcome.status, scanResult: outcome.result, $inc: { scanAttempts: 1 } });
  if (outcome.status === "infected") {
    await purgeOne(media, "infected");
    await InitiativeEntry.updateMany({ media: media._id }, { $addToSet: { flags: "infected" }, status: "flagged" });
  }
  if (outcome.status === "clean") await approveAfterCleanScan(media);
  return outcome.status;
}

// مشاركة عُلّمت فقط لأن الفحص لم يكتمل وقت الإرسال: بعد نجاح الفحص تُعتمد تلقائيًا (لو المبادرة تعتمد تلقائيًا)
async function approveAfterCleanScan(media) {
  const entries = await InitiativeEntry.find({ media: media._id, status: "flagged" });
  for (const entry of entries) {
    if (entry.flags.some((flag) => flag !== "scan_not_clean")) continue;
    const initiative = await Initiative.findById(entry.initiative).select("autoApprove preset").lean();
    if (!initiative?.autoApprove) continue;
    const at = new Date();
    entry.flags = [];
    entry.status = "approved";
    entry.history.push({ at, byName: "النظام", from: "flagged", to: "approved", reason: "اكتمل فحص الأمان" });
    await entry.save();
    require("./automationEngine").emit("initiative.entry_approved", { entry: entry._id, initiative: entry.initiative, student: entry.student });
    if (initiative.preset === "fajr") await require("./fajrCall").refresh({ initiativeId: entry.initiative, halaqaId: entry.halaqa, day: entry.day });
  }
}

async function rescanPending() {
  const pending = await InitiativeMedia.find({
    purgedAt: null, scanStatus: { $in: ["pending", "failed"] }, scanAttempts: { $lt: MAX_SCAN_ATTEMPTS },
  }).limit(50).lean();
  const result = { scanned: 0, clean: 0 };
  for (const media of pending) {
    result.scanned += 1;
    if ((await scanMedia(media)) === "clean") result.clean += 1;
  }
  return result;
}

module.exports = { purgeExpiredMedia, rescanPending, scanMedia, purgeOne };
