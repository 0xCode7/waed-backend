// «نداء الفجر»: بعد أذان الفجر بدقائق (إعداد المبادرة) تُنشر بطاقة في غرفة كل حلقة مشاركة
// («أين هم أبطال الفجر؟» / «أين أنتنّ يا نجمات الفجر؟») ويصل إشعار لولي أمر كل طالب مؤهل يفتح التسجيل مباشرة.
// البطاقة تتحدث تلقائيًا بأسماء من اعتُمد تسجيلهم اليوم («بارك الله في …»). كل شيء تلقائي بدون تدخل الإدارة.
const { Initiative, InitiativeEntry } = require("../models/initiativeModel");
const Halaqa = require("../models/halaqaModel");
const Student = require("../models/studentModel");
const User = require("../models/userModel");
const Message = require("../models/messageModel");
const L = require("./initiatives");
const { fajrTime, DEFAULT_LOCATION } = require("./prayerTimes");
const { notify } = require("./notify");

// لو الخادم كان متوقفًا: لا تُنشر بطاقة بعد ساعتين من موعدها
const LATEST_MINUTES = 120;
const keyFor = (initiativeId, halaqaId, day) => `fajr-call-${initiativeId}-${halaqaId}-${day}`;
const sid = (value) => String(value?._id || value);

// موعد النشر لليوم: أذان الفجر + الإزاحة (دالة نقية للاختبار)
function postTimeFor(initiative, day) {
  const call = initiative.call || {};
  const location = Number.isFinite(call.lat) && Number.isFinite(call.lng) ? { lat: call.lat, lng: call.lng } : DEFAULT_LOCATION;
  const fajr = fajrTime(day, location);
  if (!fajr) return null;
  const offset = Number.isFinite(call.offsetMinutes) ? call.offsetMinutes : 10;
  return new Date(fajr.getTime() + offset * 60000);
}

// هل حان وقت النشر الآن؟ (بين الموعد والموعد + LATEST_MINUTES)
function isDue(initiative, day, now) {
  const at = postTimeFor(initiative, day);
  if (!at) return false;
  const since = (now.getTime() - at.getTime()) / 60000;
  return since >= 0 && since <= LATEST_MINUTES;
}

// حلقة بنات لو أغلب طلابها النشطين إناث (للنص والصورة)
async function isGirlsHalaqa(halaqaId) {
  const rows = await Student.aggregate([
    { $match: { halaqa: halaqaId, active: true } },
    { $group: { _id: "$gender", count: { $sum: 1 } } },
  ]);
  const count = (gender) => rows.find((row) => row._id === gender)?.count || 0;
  return count("female") > count("male");
}

const callText = (girls) => (girls ? "🌙 أين أنتنَّ يا نجمات الفجر؟ سجّلي صلاة الفجر" : "🌙 أين هم أبطال الفجر؟ سجّل صلاة الفجر");

// بيانات البطاقة: أسماء من اعتُمد تسجيلهم اليوم في هذه الحلقة (الاسم المختصر فقط)
async function buildPayload(initiative, halaqa, day, girls) {
  const entries = await InitiativeEntry.find({ initiative: initiative._id, halaqa: halaqa._id, day, status: "approved" })
    .select("student submittedAt").sort("submittedAt").lean();
  const students = await Student.find({ _id: { $in: entries.map((e) => e.student) }, active: true }).select("fullName").lean();
  const nameOf = new Map(students.map((s) => [sid(s), L.shortName(s.fullName)]));
  return {
    initiative: sid(initiative), day, halaqa: halaqa.name, girls,
    heroes: entries.filter((e) => nameOf.has(sid(e.student))).map((e) => nameOf.get(sid(e.student))),
  };
}

async function senderFor(initiative) {
  const creator = initiative.createdBy ? await User.findById(initiative.createdBy).select("name role active").lean() : null;
  if (creator?.active !== false && creator) return creator;
  return User.findOne({ role: "admin", active: true }).select("name role").lean();
}

// المهمة الدورية: تنشر البطاقة مرة واحدة لكل حلقة في اليوم وترسل الإشعارات
async function run({ now = new Date(), post } = {}) {
  let posted = 0;
  let notified = 0;
  const initiatives = await Initiative.find({ preset: "fajr", status: "active", "call.enabled": { $ne: false } }).lean();
  for (const initiative of initiatives) {
    const day = L.localParts(now, initiative.timezone).day;
    if (day < initiative.startDay || day > initiative.endDay) continue;
    if (!isDue(initiative, day, now)) continue;
    const sender = await senderFor(initiative);
    if (!sender) continue;
    const halaqas = await Halaqa.find({ _id: { $in: initiative.halaqas || [] }, active: true }).select("name").lean();
    let postedNow = 0;
    let pending = 0;
    for (const halaqa of halaqas) {
      const key = keyFor(initiative._id, halaqa._id, day);
      if (await Message.exists({ clientKey: key })) continue;
      pending += 1;
      const girls = await isGirlsHalaqa(halaqa._id);
      const result = await post({
        halaqaId: halaqa._id, sender, kind: "fajr_call", text: callText(girls),
        payload: await buildPayload(initiative, halaqa, day, girls), key,
      });
      if (result) { posted += 1; postedNow += 1; }
    }
    // الإشعارات مع أول نشر لليوم (مفاتيحها تمنع التكرار لو نُشرت بطاقات الحلقات على أكثر من دورة)
    if (postedNow || (!halaqas.length && !pending)) notified += await notifyParents(initiative, day);
  }
  return { posted, notified };
}

// إشعار لولي أمر (وحساب الطالب إن وجد) لكل طالب مؤهل لم يسجّل اليوم بعد. المفتاح يمنع التكرار.
async function notifyParents(initiative, day) {
  const students = await Student.find({
    active: true,
    $or: [{ halaqa: { $in: initiative.halaqas || [] } }, { _id: { $in: initiative.includeStudents || [] } }],
  }).select("fullName gender parent userAccount").lean();
  if (!students.length) return 0;
  const done = new Set((await InitiativeEntry.find({ initiative: initiative._id, day, student: { $in: students.map((s) => s._id) } })
    .select("student").lean()).map((e) => sid(e.student)));
  const entries = [];
  for (const student of students) {
    if (done.has(sid(student))) continue;
    const name = student.fullName.split(" ")[0];
    const girl = student.gender === "female";
    const link = `/dashboard/initiatives/${initiative._id}?student=${student._id}`;
    const base = { type: "initiative", link, title: girl ? "🌙 أين أنتنَّ يا نجمات الفجر؟" : "🌙 أين هم أبطال الفجر؟" };
    if (student.parent && initiative.allowParentProxy !== false) {
      entries.push({ ...base, user: student.parent, key: `fajr_call:${initiative._id}:${student._id}:${day}:p`, body: `سجّل صلاة الفجر لـ${name} اليوم` });
    }
    if (student.userAccount) {
      entries.push({ ...base, user: student.userAccount, key: `fajr_call:${initiative._id}:${student._id}:${day}:s`, body: girl ? "سجّلي صلاة الفجر اليوم" : "سجّل صلاة الفجر اليوم" });
    }
  }
  if (entries.length) await notify(entries);
  return entries.length;
}

// تحديث بطاقة حلقة الطالب بعد اعتماد/رفض تسجيل (لا تُنشر بطاقة جديدة لو لم تُنشر بعد). الفشل لا يُفشل الطلب.
async function refresh({ initiativeId, halaqaId, day }) {
  try {
    if (!halaqaId) return;
    const key = keyFor(initiativeId, halaqaId, day);
    const message = await Message.findOne({ clientKey: key }).select("payload").lean();
    if (!message) return;
    const initiative = await Initiative.findById(initiativeId).lean();
    const halaqa = await Halaqa.findById(halaqaId).select("name").lean();
    if (!initiative || !halaqa) return;
    const girls = Boolean(message.payload?.girls);
    const sender = await senderFor(initiative);
    if (!sender) return;
    const { postToHalaqaRoom } = require("../controllers/chatController");
    await postToHalaqaRoom({
      halaqaId: halaqa._id, sender, kind: "fajr_call", text: callText(girls),
      payload: await buildPayload(initiative, halaqa, day, girls), key, onlyIfExists: true,
    });
  } catch (error) {
    console.error("[fajr-call] refresh failed:", error.message);
  }
}

module.exports = { run, refresh, postTimeFor, isDue, keyFor, callText, LATEST_MINUTES };
