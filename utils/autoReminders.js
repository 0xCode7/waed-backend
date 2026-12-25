// تذكيرات تلقائية جديدة (الإدارة تتحكم في كل نوع من «التشغيل والمهام»):
// 1) تذكير المعلم يسجّل الجلسة: لو يوم الحلقة وعدّى على موعدها afterMinutes ومفيش جلسة مسجلة لليوم.
//    ولو فضل اليوم من غير جلسة، المشرف بياخد تنبيه تاني يوم الصبح (escalate).
// 2) تذكير الاشتراك لولي الأمر: لو عليه مبلغ متأخر (بعد مهلة السماح في إعدادات المالية)، مرة كل repeatDays.
//    بيبدأ مقفول لحد ما الإدارة تفتحه.
// المفاتيح ثابتة لكل حلقة/يوم أو لكل ولي أمر/فترة ← نفس التذكير مايتبعتش مرتين حتى لو المهمة اشتغلت أكتر من مرة.
const Halaqa = require("../models/halaqaModel");
const HalaqaReport = require("../models/halaqaReportModel");
const Student = require("../models/studentModel");
const Setting = require("../models/settingModel");
const { notify } = require("./notify");
const { today, addDays } = require("./dates");
const { effectiveDays } = require("./schedule");
const { ledgersFor } = require("./financeLedger");
const { toPounds } = require("./money");

const TZ = () => process.env.CENTER_TIMEZONE || "Africa/Cairo";

const KINDS = {
  session: {
    key: "session_reminders",
    label: "تذكير المعلم بتسجيل الجلسة",
    defaults: { enabled: true, afterMinutes: 90, escalate: true, escalateHour: 10 },
  },
  fees: {
    key: "fee_reminders",
    label: "تذكير أولياء الأمور بالاشتراك المتأخر",
    defaults: { enabled: false, hour: 12, repeatDays: 7 },
  },
};

const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });

async function getSettings(kind) {
  const def = KINDS[kind];
  const doc = await Setting.findOne({ key: def.key }).lean();
  return { ...def.defaults, ...(doc?.value || {}) };
}

function intIn(value, min, max, message) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw badRequest(message);
  return n;
}

function parseSettings(kind, body = {}) {
  const value = {};
  if (body.enabled !== undefined) value.enabled = body.enabled === true;
  if (kind === "session") {
    if (body.afterMinutes !== undefined) value.afterMinutes = intIn(body.afterMinutes, 15, 600, "وقت التذكير بعد الموعد من 15 دقيقة إلى 10 ساعات");
    if (body.escalate !== undefined) value.escalate = body.escalate === true;
    if (body.escalateHour !== undefined) value.escalateHour = intIn(body.escalateHour, 6, 22, "ساعة تنبيه المشرف بين 6 صباحًا و10 مساءً");
  } else {
    if (body.hour !== undefined) value.hour = intIn(body.hour, 8, 21, "ساعة التذكير بين 8 صباحًا و9 مساءً");
    if (body.repeatDays !== undefined) value.repeatDays = intIn(body.repeatDays, 3, 31, "التكرار من 3 إلى 31 يوم");
  }
  return value;
}

// الوقت المحلي للمركز: { day: 0..6 (الأحد = 0), minutes }
function centerClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TZ(), weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { weekday, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

const toMinutes = (time) => (/^\d{2}:\d{2}$/.test(time || "") ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) : null);

// الحلقات اللي المفروض اتعقدت يوم weekday ومعدّى على موعدها afterMinutes (للنهارده) أو أي وقت (لامبارح)
function dueHalaqas(halaqas, weekday, minutesNow, afterMinutes) {
  return halaqas.filter((h) => {
    if (!effectiveDays(h).includes(weekday)) return false;
    if (minutesNow === null) return true;
    const start = toMinutes(h.startTime);
    return start !== null && minutesNow >= start + afterMinutes;
  });
}

async function missingSessions(halaqas, day) {
  if (!halaqas.length) return [];
  const done = new Set((await HalaqaReport.find({ halaqa: { $in: halaqas.map((h) => h._id) }, day }).select("halaqa").lean()).map((r) => String(r.halaqa)));
  return halaqas.filter((h) => !done.has(String(h._id)));
}

async function runSessionReminders(settings = null, now = new Date()) {
  const cfg = settings || await getSettings("session");
  if (!cfg.enabled) return null;
  const clock = centerClock(now);
  const day = today(now);
  const halaqas = await Halaqa.find({ active: true }).select("name teacher supervisor days schedule startTime").lean();
  const entries = [];
  const todayMissing = await missingSessions(dueHalaqas(halaqas, clock.weekday, clock.minutes, cfg.afterMinutes), day);
  todayMissing.forEach((h) => entries.push({
    user: h.teacher, type: "supervision", key: `session_missing:${h._id}:${day}`,
    title: `لسه جلسة النهارده في حلقة ${h.name} ماتسجلتش`,
    body: "سجّل الحضور والتسميع من صفحة الحلقة عشان أولياء الأمور يوصلهم التقرير والكروت.",
    link: `/dashboard/halaqas/${h._id}`,
  }));
  let escalated = 0;
  if (cfg.escalate && clock.minutes >= cfg.escalateHour * 60) {
    const yesterday = addDays(day, -1);
    const missing = await missingSessions(dueHalaqas(halaqas, (clock.weekday + 6) % 7, null, 0), yesterday);
    missing.filter((h) => h.supervisor).forEach((h) => {
      escalated += 1;
      entries.push({
        user: h.supervisor, type: "supervision", key: `session_missing_supervisor:${h._id}:${yesterday}`,
        title: `حلقة ${h.name} ماسجلتش جلسة امبارح`,
        body: `يوم ${yesterday} كان يوم حلقة ومفيش جلسة متسجلة. تابع مع المعلم.`,
        link: `/dashboard/halaqas/${h._id}`,
      });
    });
  }
  const created = entries.length ? await notify(entries, { throwOnError: true }) : 0;
  return { day, teachers: todayMissing.length, supervisors: escalated, created };
}

// رقم «الفترة» للتكرار: كل repeatDays يوم مفتاح جديد
const periodIndex = (day, repeatDays) => Math.floor(Date.parse(`${day}T00:00:00Z`) / 86400000 / repeatDays);

async function runFeeReminders(settings = null, now = new Date()) {
  const cfg = settings || await getSettings("fees");
  if (!cfg.enabled) return null;
  const day = today(now);
  const period = periodIndex(day, cfg.repeatDays);
  let lastId = null; let students = 0; let parents = 0; let created = 0;
  for (;;) {
    const batch = await Student.find({ active: true, ...(lastId ? { _id: { $gt: lastId } } : {}) })
      .select("fullName parent").sort({ _id: 1 }).limit(300).lean();
    if (!batch.length) break;
    lastId = batch[batch.length - 1]._id;
    students += batch.length;
    const ledgers = await ledgersFor(batch.map((s) => s._id));
    const byParent = new Map();
    batch.forEach((s) => {
      const overdue = ledgers.get(String(s._id))?.overdueMinor || 0;
      if (!s.parent || overdue <= 0) return;
      const key = String(s.parent);
      const row = byParent.get(key) || { parent: s.parent, names: [], minor: 0 };
      row.names.push(s.fullName.split(" ")[0]); row.minor += overdue;
      byParent.set(key, row);
    });
    const entries = [...byParent.values()].map((row) => ({
      user: row.parent, type: "finance", key: `fee_due:${row.parent}:${period}`,
      title: "تذكير بالاشتراك الشهري",
      body: `متأخر ${toPounds(row.minor)} جنيه على اشتراك ${row.names.join(" و")}. لو دفعت خلاص تجاهل الرسالة دي.`,
      link: "/dashboard/children",
    }));
    parents += entries.length;
    if (entries.length) created += await notify(entries, { throwOnError: true });
  }
  return { day, students, parents, created };
}

module.exports = { KINDS, getSettings, parseSettings, centerClock, dueHalaqas, periodIndex, runSessionReminders, runFeeReminders };
