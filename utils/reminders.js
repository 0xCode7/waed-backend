// تذكيرات الواجبات المستحقة لولي الأمر والطالب (إن كان له حساب).
// نفس مفتاح الإشعار homework_due:<id> المستخدم عند فتح الإشعارات ← لا تكرار بين الطريقتين.
// لا تذكير لواجب مكتمل أو أبلغ الطالب/ولي الأمر بإنجازه، ولا لجلسة لم تُنشر، ولا لحساب موقوف (notify يتحقق).
const Student = require("../models/studentModel");
const Homework = require("../models/homeworkModel");
const HalaqaReport = require("../models/halaqaReportModel");
const Setting = require("../models/settingModel");
const { notify, homeworkText } = require("./notify");
const { today, addDays } = require("./dates");

const DEFAULTS = { enabled: true, hour: 16, today: true, tomorrow: true };

async function getSettings() {
  const doc = await Setting.findOne({ key: "homework_reminders" }).lean();
  return { ...DEFAULTS, ...(doc?.value || {}) };
}

function parseSettings(body) {
  const value = {};
  if (body.enabled !== undefined) value.enabled = body.enabled === true;
  if (body.today !== undefined) value.today = body.today === true;
  if (body.tomorrow !== undefined) value.tomorrow = body.tomorrow === true;
  if (body.hour !== undefined) {
    const hour = Number(body.hour);
    if (!Number.isInteger(hour) || hour < 6 || hour > 22) throw Object.assign(new Error("وقت التذكير بين 6 صباحًا و10 مساءً"), { statusCode: 400 });
    value.hour = hour;
  }
  return value;
}

// ساعة المركز الحالية (0-23)
function centerHour(now = new Date()) {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: process.env.CENTER_TIMEZONE || "Africa/Cairo", hour: "numeric", hourCycle: "h23" }).format(now));
}

// يبني الإشعارات لمجموعة طلاب. students: [{ _id, fullName, parent, userAccount }]
async function entriesFor(students, days) {
  if (!students.length || !days.length) return [];
  const todayDay = today();
  const homework = await Homework.find({ student: { $in: students.map((s) => s._id) }, status: "pending", selfDoneAt: null, dueDay: { $in: days } })
    .select("student type portion description dueDay session").lean();
  if (!homework.length) return [];
  const published = new Set((await HalaqaReport.find({ _id: { $in: homework.map((h) => h.session) }, status: { $ne: "open" } }).select("_id").lean()).map((s) => String(s._id)));
  const byId = new Map(students.map((s) => [String(s._id), s]));
  const entries = [];
  homework.filter((item) => published.has(String(item.session))).forEach((item) => {
    const student = byId.get(String(item.student));
    if (!student) return;
    const when = item.dueDay === todayDay ? "اليوم" : "غدًا";
    const name = student.fullName.split(" ")[0];
    const body = homeworkText([item]);
    if (student.parent) {
      entries.push({ user: student.parent, type: "homework_due", key: `homework_due:${item._id}`, title: `موعد واجب ${name} ${when}`, body, link: `/dashboard/children/${item.student}?tab=homework` });
    }
    if (student.userAccount) {
      entries.push({ user: student.userAccount, type: "homework_due", key: `homework_due:${item._id}`, title: `موعد واجبك ${when}`, body, link: "/dashboard/homework" });
    }
  });
  return entries;
}

// المهمة اليومية: كل الطلاب النشطين، على دفعات
async function sendDueReminders(settings) {
  const todayDay = today();
  const days = [settings.today && todayDay, settings.tomorrow && addDays(todayDay, 1)].filter(Boolean);
  let students = 0;
  let created = 0;
  let lastId = null;
  for (;;) {
    const batch = await Student.find({ active: true, ...(lastId ? { _id: { $gt: lastId } } : {}) })
      .select("fullName parent userAccount").sort({ _id: 1 }).limit(500).lean();
    if (!batch.length) break;
    lastId = batch[batch.length - 1]._id;
    students += batch.length;
    created += await notify(await entriesFor(batch, days), { throwOnError: true });
  }
  return { day: todayDay, days, students, created };
}

module.exports = { DEFAULTS, getSettings, parseSettings, centerHour, entriesFor, sendDueReminders };
