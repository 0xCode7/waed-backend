// «أول الحاضرين»: بعد 10 دقائق من موعد الحلقة تُرسل بطاقة لغرفة الحلقة فيها الطلاب الذين وصلوا
// قبل الموعد أو حتى 5 دقائق بعده (وقت الوصول المسجل/المعدّل من المعلم). بطاقة واحدة لكل جلسة.
const HalaqaReport = require("../models/halaqaReportModel");
const Halaqa = require("../models/halaqaModel");
const FollowUp = require("../models/studentFollowUpModel");
const Student = require("../models/studentModel");
const User = require("../models/userModel");
const Message = require("../models/messageModel");
const { today, dayOf } = require("./dates");
const { ATTENDED } = require("./education");
const daily = require("./dailyEvaluation");

// بعد 3 ساعات من الموعد لا تُرسل (مثلًا بعد توقف الخادم) حتى لا تصل بطاقة قديمة
const LATEST_MINUTES = 180;
const keyFor = (sessionId) => `first-attendees-${sessionId}`;

// ميعاد الوصول بتوقيت الحلقة للعرض على الكارت (مثال: 2:41 م)
function clockLabel(date) {
  const minutes = daily.localMinutes(date);
  if (minutes === null || minutes === undefined) return null;
  const h24 = Math.floor(minutes / 60) % 24, m = minutes % 60, h12 = h24 % 12 || 12;
  return `${h12}:${String(m).padStart(2, "0")} ${h24 < 12 ? "ص" : "م"}`;
}

// الطلاب المؤهلون من سجلات جلسة واحدة (دالة نقية للاختبار)
function eligible(records, { day, startTime }) {
  const start = daily.minutesOfTime(startTime);
  if (start === null) return [];
  return records
    .filter((r) => ATTENDED.includes(r.attendance) && r.arrivedAt && dayOf(r.arrivedAt) === day)
    .filter((r) => daily.localMinutes(r.arrivedAt) <= start + daily.ON_TIME_GRACE_MINUTES)
    .sort((a, b) => new Date(a.arrivedAt) - new Date(b.arrivedAt));
}

// بيانات الكارت بالترتيب اللي اتبعت بيه السجلات (بحقول مسموحة فقط)
async function buildPayload({ session, halaqa, day, records }) {
  const students = await Student.find({ _id: { $in: records.map((r) => r.student) }, active: true }).select("fullName gender photoVersion").lean();
  const byId = new Map(students.map((s) => [String(s._id), s]));
  return {
    session: String(session._id), day, halaqa: halaqa.name, startTime: halaqa.startTime,
    students: records.filter((r) => byId.has(String(r.student))).map((r) => {
      const s = byId.get(String(r.student));
      return { id: String(s._id), name: s.fullName, photoVersion: s.photoVersion || null, time: r.arrivedAt ? clockLabel(r.arrivedAt) : null };
    }),
    // كارت بنات (من غير صور) لو أغلب الحاضرين بنات
    girls: students.filter((s) => s.gender === "female").length > students.length / 2,
  };
}

async function run({ now = new Date(), post } = {}) {
  const day = today(now);
  const nowMinutes = daily.localMinutes(now);
  const sessions = await HalaqaReport.find({ day }).select("halaqa teacher day").lean();
  let posted = 0;
  for (const session of sessions) {
    const halaqa = await Halaqa.findById(session.halaqa).select("name startTime teacher active").lean();
    const start = daily.minutesOfTime(halaqa?.startTime);
    if (!halaqa?.active || start === null) continue;
    const since = nowMinutes - start;
    if (since < daily.FIRST_ATTENDEES_POST_AFTER_MINUTES || since > LATEST_MINUTES) continue;
    if (await Message.exists({ clientKey: keyFor(session._id) })) continue;
    const records = await FollowUp.find({ report: session._id }).select("student attendance arrivedAt").lean();
    const list = eligible(records, { day, startTime: halaqa.startTime });
    if (!list.length) continue;
    const payload = await buildPayload({ session, halaqa, day, records: list });
    if (!payload.students.length) continue;
    const sender = await User.findById(session.teacher || halaqa.teacher).select("name role").lean();
    if (!sender) continue;
    await post({
      halaqaId: halaqa._id, sender, kind: "first_attendees",
      text: `🌟 أول الحاضرين في حلقة ${halaqa.name} — ${payload.students.length} طالب`, payload, key: keyFor(session._id),
    });
    posted += 1;
  }
  return { posted };
}

module.exports = { buildPayload, clockLabel, run, eligible, keyFor, LATEST_MINUTES };
