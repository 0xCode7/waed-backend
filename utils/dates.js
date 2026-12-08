// التواريخ التعليمية تُحسب بتوقيت المركز (القاهرة افتراضيًا) بصيغة يوم ثابتة YYYY-MM-DD،
// علشان "جلسة اليوم" ما تتأثرش بتوقيت السيرفر.
const AppError = require("./appError");

const DAY_MS = 24 * 60 * 60 * 1000;
const timeZone = () => process.env.CENTER_TIMEZONE || "Africa/Cairo";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// اليوم (YYYY-MM-DD) لتاريخ معيّن بتوقيت المركز
function dayOf(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timeZone(), year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(date));
  const get = (type) => parts.find((part) => part.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

const today = (now = new Date()) => dayOf(now);

function isValidDay(value) {
  if (typeof value !== "string" || !DAY_RE.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function assertDay(value, message = "التاريخ غير صحيح") {
  if (!isValidDay(value)) throw new AppError(message, 400);
  return value;
}

// تاريخ مخزن للجلسة: منتصف اليوم UTC (ثابت للترتيب والعرض)
const dateFromDay = (day) => new Date(`${day}T12:00:00Z`);

function addDays(day, count) {
  const date = dateFromDay(day);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

const daysBetween = (from, to) => Math.round((dateFromDay(to) - dateFromDay(from)) / DAY_MS);

// يوم الأسبوع (0 = الأحد ... 6 = السبت) لليوم المعطى
const weekdayOf = (day) => dateFromDay(day).getUTCDay();

// فترة تقرير: from/to اختياريان، الافتراضي آخر 30 يومًا، والحد الأقصى سنة
function parsePeriod(query = {}, { defaultDays = 30, maxDays = 366 } = {}) {
  const to = query.to === undefined ? today() : assertDay(query.to, "تاريخ نهاية الفترة غير صحيح");
  const from = query.from === undefined ? addDays(to, -(defaultDays - 1)) : assertDay(query.from, "تاريخ بداية الفترة غير صحيح");
  if (from > to) throw new AppError("بداية الفترة يجب أن تكون قبل نهايتها", 400);
  if (daysBetween(from, to) > maxDays) throw new AppError("الفترة أطول من المسموح (سنة)", 400);
  return { from, to };
}

module.exports = {
  timeZone, dayOf, today, isValidDay, assertDay, dateFromDay, addDays, daysBetween, weekdayOf, parsePeriod,
};
