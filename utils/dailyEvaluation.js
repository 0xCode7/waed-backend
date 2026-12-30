// تقييم اليوم من 50 (تقييم فرسان الحلقات) لكل طالب حاضر في الجلسة.
// الحفظ والتبكير والفجر تُحسب هنا من بيانات محفوظة فعلًا، وباقي البنود يقيّمها المعلم.
// البند غير المسجل يظهر "ناقص" ولا يُفترض له رقم.
const AppError = require("./appError");
const { timeZone } = require("./dates");

const MAX_TOTAL = 50;

// الحفظ: ممتاز 5، جيد جدًا 4، جيد 3، ضعيف 2، إعادة 1
const GRADE_POINTS = Object.freeze({ excellent: 5, very_good: 4, good: 3, weak: 2, repeat: 1 });

// الفجر من مبادرة رجال الفجر: مكان الصلاة يختاره الطالب أو ولي الأمر عند التوثيق
const FAJR_PLACES = Object.freeze(["mosque_jamaah", "home_jamaah", "home_ontime", "after_time"]);
const FAJR_PLACE_LABELS = Object.freeze({
  mosque_jamaah: "في المسجد جماعة",
  home_jamaah: "في البيت جماعة",
  home_ontime: "في وقتها في البيت فردًا",
  after_time: "بعد دخول وقت الصبح",
});
const FAJR_POINTS = Object.freeze({ mosque_jamaah: 10, home_jamaah: 8, home_ontime: 5, after_time: 3 });

// بنود يقيّمها المعلم
const RATED = Object.freeze(["behavior", "attention", "listening"]);
const BAG_VALUES = Object.freeze([0, 5]);
const PORTION_ITEMS = Object.freeze(["memorization", "review", "farReview"]);

const ITEMS = Object.freeze([
  { key: "memorization", label: "الجديد", max: 5 },
  { key: "review", label: "الصغرى", max: 5 },
  { key: "farReview", label: "الكبرى", max: 5 },
  { key: "fajr", label: "صلاة الفجر", max: 10 },
  { key: "punctuality", label: "التبكير", max: 5 },
  { key: "behavior", label: "السلوك", max: 5 },
  { key: "attention", label: "الانتباه", max: 5 },
  { key: "listening", label: "الاستماع", max: 5 },
  { key: "bag", label: "الحقيبة", max: 5 },
]);

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutesOfTime = (value) => {
  const match = TIME_RE.exec(value || "");
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

// دقائق اليوم المحلية (بتوقيت المركز) لتاريخ معيّن
function localMinutes(date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timeZone(), hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(date));
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  return get("hour") * 60 + get("minute");
}

// "HH:MM" في يوم الجلسة بتوقيت المركز → Date
function dateAtLocalTime(day, time) {
  const minutes = minutesOfTime(time);
  if (minutes === null) throw new AppError("وقت الوصول غير صحيح", 400);
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timeZone(), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(guess));
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  const asLocal = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return new Date(guess - (asLocal - guess));
}

// "HH:MM" لوقت الوصول بتوقيت المركز (للعرض والتعديل)
function localTimeOf(date) {
  if (!date) return null;
  const minutes = localMinutes(date);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

// سماح الوصول: حتى 5 دقائق بعد الموعد يُعد في الموعد (نفس قاعدة «أول الحاضرين»)
const ON_TIME_GRACE_MINUTES = 5;
// صورة «أول الحاضرين» تُرسل بعد 10 دقائق من الموعد (5 دقائق إضافية لتسجيل الحضور)
const FIRST_ATTENDEES_POST_AFTER_MINUTES = 10;

// التبكير: حتى 5 دقائق بعد الموعد 5، حتى ربع ساعة 4، أقل من نصف ساعة 2، نصف ساعة فأكثر 0
function punctualityPoints(minutesLate) {
  if (minutesLate === null || minutesLate === undefined) return null;
  if (minutesLate <= ON_TIME_GRACE_MINUTES) return 5;
  if (minutesLate <= 15) return 4;
  if (minutesLate < 30) return 2;
  return 0;
}

function minutesLateOf(arrivedAt, startTime) {
  const start = minutesOfTime(startTime);
  if (!arrivedAt || start === null) return null;
  return localMinutes(arrivedAt) - start;
}

// «متأخر» بيتحدد من وقت الوصول: نصف ساعة فأكثر بعد الموعد
const LATE_AFTER_MINUTES = 30;
const attendanceFor = (arrivedAt, startTime) => {
  const late = minutesLateOf(arrivedAt, startTime);
  if (late === null) return null;
  return late >= LATE_AFTER_MINUTES ? "late" : "present";
};

// بنود المعلم من جسم الطلب: undefined = بدون تغيير، null = مسح
function parseEvaluation(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new AppError("بيانات التقييم غير صحيحة", 400);
  const out = {};
  for (const key of RATED) {
    if (value[key] === undefined || value[key] === null || value[key] === "") continue;
    const number = Number(value[key]);
    if (!Number.isInteger(number) || number < 0 || number > 5) throw new AppError("درجات التقييم من 0 إلى 5", 400);
    out[key] = number;
  }
  if (value.bag !== undefined && value.bag !== null && value.bag !== "") {
    const bag = Number(value.bag);
    if (!BAG_VALUES.includes(bag)) throw new AppError("درجة الحقيبة 5 أو 0", 400);
    out.bag = bag;
  }
  if (value.behaviorNote !== undefined && value.behaviorNote !== null) {
    if (typeof value.behaviorNote !== "string") throw new AppError("ملاحظة السلوك غير صحيحة", 400);
    const note = value.behaviorNote.trim();
    if (note.length > 300) throw new AppError("ملاحظة السلوك أطول من 300 حرف", 400);
    if (note) out.behaviorNote = note;
  }
  return Object.keys(out).length ? out : null;
}

// fajr: { place, status } من مشاركة اليوم المعتمدة في مبادرة الفجر، أو null لو لم يوثّق
function computeDaily(record, { startTime, fajr } = {}) {
  if (!record || !["present", "late"].includes(record.attendance)) return null;
  const evaluation = record.evaluation || {};
  const minutesLate = minutesLateOf(record.arrivedAt, startTime);
  const values = {
    memorization: GRADE_POINTS[record.memorization?.grade] ?? null,
    review: GRADE_POINTS[record.review?.grade] ?? null,
    farReview: GRADE_POINTS[record.farReview?.grade] ?? null,
    // لم يوثّق الفجر = 0 (لم يصلِّ حسب جدول التقييم)
    fajr: fajr?.status === "approved" ? (FAJR_POINTS[fajr.place] ?? 0) : 0,
    punctuality: punctualityPoints(minutesLate),
    behavior: evaluation.behavior ?? null,
    attention: evaluation.attention ?? null,
    listening: evaluation.listening ?? null,
    bag: evaluation.bag ?? null,
  };
  // أقسام التسميع اختيارية: القسم اللي المعلم ما سجلش فيه مقطع «مش عليه» (skipped) مش «ناقص»
  const items = ITEMS.map((item) => {
    const skipped = PORTION_ITEMS.includes(item.key) && !record[item.key]?.surah;
    return { ...item, points: values[item.key], skipped, missing: !skipped && values[item.key] === null };
  });
  const missing = items.filter((item) => item.missing).map((item) => item.key);
  return {
    items,
    total: items.reduce((sum, item) => sum + (item.points || 0), 0),
    max: MAX_TOTAL,
    complete: missing.length === 0,
    missing,
    arrivalTime: localTimeOf(record.arrivedAt),
    minutesLate,
    behaviorNote: evaluation.behaviorNote || null,
    fajr: fajr ? { place: fajr.place || null, placeLabel: FAJR_PLACE_LABELS[fajr.place] || null, status: fajr.status } : null,
  };
}

// ما يمنع إنهاء الجلسة: البنود التي يملؤها المعلم. الفجر من المبادرة، والتبكير يكفيه وجود وقت الوصول
// (لو الحلقة بلا وقت بداية لا يُحسب التبكير، ولا يُمنع الإنهاء بسببه)
function missingForCompletion(daily) {
  if (!daily) return [];
  const missing = daily.missing.filter((key) => key !== "fajr" && key !== "punctuality");
  if (!daily.arrivalTime) missing.push("punctuality");
  return missing;
}

// الإلزام: الواجهة الجديدة ترسل dailyEvaluation: true مع إنهاء الجلسة فيُطلب التقييم كاملًا.
// الواجهات القديمة (قبل خانات التقييم) لا ترسله فلا تُمنع من الإنهاء أثناء الانتقال.
// DAILY_EVALUATION_REQUIRED=true يفرضه دائمًا، و=false يعطله دائمًا.
function completionRequired(requestedByClient) {
  if (process.env.DAILY_EVALUATION_REQUIRED === "true") return true;
  if (process.env.DAILY_EVALUATION_REQUIRED === "false") return false;
  return requestedByClient === true;
}

module.exports = {
  MAX_TOTAL, GRADE_POINTS, ON_TIME_GRACE_MINUTES, FIRST_ATTENDEES_POST_AFTER_MINUTES, localMinutes, minutesOfTime, FAJR_PLACES, FAJR_PLACE_LABELS, FAJR_POINTS, ITEMS,
  punctualityPoints, minutesLateOf, attendanceFor, LATE_AFTER_MINUTES, localTimeOf, dateAtLocalTime, parseEvaluation, computeDaily, missingForCompletion,
  completionRequired,
};
