// التحقق من بيانات المتابعة التعليمية وحسابات التقارير (دوال نقية قابلة للاختبار)
const AppError = require("./appError");
const { ayahCount, portionAyahs, formatPortion } = require("./quran");
const { portionPages } = require("./quranPages");
const { dayOf } = require("./dates");

const ATTENDANCE = ["present", "late", "absent", "excused"];
const ATTENDED = ["present", "late"];
const { GRADES } = require("../models/portionSchema");
const GRADE_LABELS = { excellent: "ممتاز", very_good: "جيد جدًا", good: "جيد", weak: "ضعيف", repeat: "يحتاج إعادة" };
const ATTENDANCE_LABELS = { present: "حاضر", late: "متأخر", absent: "غائب", excused: "غائب بعذر" };
// للتقارير فقط: ترتيب عددي للتقييم (4 = ممتاز)
const GRADE_SCORE = { excellent: 4, very_good: 3, good: 2, weak: 1.5, repeat: 1 };

const isInt = (value) => Number.isInteger(value);

function assertAttendance(value) {
  if (!ATTENDANCE.includes(value)) throw new AppError("حالة الحضور غير صحيحة", 400);
  return value;
}

function parseGrade(value, label = "التقييم") {
  if (value === null || value === "") return null;
  if (!GRADES.includes(value)) throw new AppError(`${label} غير صحيح`, 400);
  return value;
}

// مقطع قرآني: null/undefined = فارغ. التحقق من رقم السورة وحدود آياتها
const MAX_EXTRA_RANGES = 10;
function parsePortion(value, { graded = false, label = "المقطع", span = false, multi = false } = {}) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new AppError(`${label} غير صحيح`, 400);
  const surah = Number(value.surah);
  const fromAyah = Number(value.fromAyah);
  const toAyah = value.toAyah === undefined || value.toAyah === null || value.toAyah === "" ? fromAyah : Number(value.toAyah);
  if (!isInt(surah) || surah < 1 || surah > 114) throw new AppError(`اختر السورة في ${label}`, 400);
  const max = ayahCount(surah);
  const toSurah = span && value.toSurah ? Number(value.toSurah) : surah;
  if (!isInt(toSurah) || toSurah < surah || toSurah > 114) throw new AppError(`ترتيب السور في ${label} غير صحيح`, 400);
  const across = toSurah > surah;
  if (!isInt(fromAyah) || !isInt(toAyah) || fromAyah < 1 || fromAyah > max || toAyah < 1 || toAyah > ayahCount(toSurah) || (!across && fromAyah > toAyah)) {
    throw new AppError(`آيات ${label} غير صحيحة (السورة ${max} آية)`, 400);
  }
  const portion = { surah, fromAyah, toAyah, ...(across ? { toSurah } : {}) };
  if (multi && value.extra !== undefined && value.extra !== null) {
    if (!Array.isArray(value.extra) || value.extra.length > MAX_EXTRA_RANGES) throw new AppError(`المقاطع الإضافية في ${label} غير صحيحة`, 400);
    const extra = value.extra.filter((item) => item && item.surah).map((item) => parsePortion(item, { label, span }));
    if (extra.length) portion.extra = extra;
  }
  if (graded) {
    if (value.grade !== undefined && value.grade !== null && value.grade !== "") portion.grade = parseGrade(value.grade, `تقييم ${label}`);
    if (value.mistakes !== undefined && value.mistakes !== null && value.mistakes !== "") {
      const mistakes = Number(value.mistakes);
      if (!isInt(mistakes) || mistakes < 0 || mistakes > 99) throw new AppError(`عدد الأخطاء في ${label} غير صحيح`, 400);
      portion.mistakes = mistakes;
    }
  }
  return portion;
}

// أخطاء مرتبطة بآيات: [{ kind: hifz|tajweed, part, surah, ayah, note }] — حد أقصى 50
const MISTAKE_KINDS = ["hifz", "tajweed"];
const MISTAKE_PARTS = ["memorization", "review", "farReview"];
function parseMistakeLog(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!Array.isArray(value) || value.length > 50) throw new AppError("قائمة الأخطاء غير صحيحة", 400);
  if (!value.length) return null;
  return value.map((item) => {
    const surah = Number(item?.surah);
    const ayah = Number(item?.ayah);
    if (!MISTAKE_KINDS.includes(item?.kind)) throw new AppError("نوع الخطأ غير صحيح", 400);
    if (!isInt(surah) || surah < 1 || surah > 114 || !isInt(ayah) || ayah < 1 || ayah > ayahCount(surah)) throw new AppError("آية الخطأ غير صحيحة", 400);
    const part = item.part === undefined ? "memorization" : item.part;
    if (!MISTAKE_PARTS.includes(part)) throw new AppError("موضع الخطأ غير صحيح", 400);
    const note = parseNote(item.note, 120, "ملاحظة الخطأ");
    return { kind: item.kind, part, surah, ayah, ...(note ? { note } : {}) };
  });
}

function parseNote(value, max, label) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new AppError(`${label} غير صحيحة`, 400);
  const text = value.trim();
  if (text.length > max) throw new AppError(`${label} أطول من ${max} حرف`, 400);
  return text || null;
}

// يوم الجلسة: الحقل الجديد أو مشتق من التاريخ للجلسات القديمة
const sessionDay = (session) => session?.day || (session?.date ? dayOf(session.date) : null);

const percent = (part, total) => (total ? Math.round((part / total) * 100) : null);

// ملخص سجلات طالب أو حلقة في فترة. records: متابعات (مع جلستها)
function summarizeRecords(records) {
  const attendance = { present: 0, late: 0, absent: 0, excused: 0 };
  let memorizationAyahs = 0;
  let reviewAyahs = 0;
  let memorizationSessions = 0;
  let reviewSessions = 0;
  let farReviewAyahs = 0;
  let farReviewSessions = 0;
  let memorizationPages = 0;
  let reviewPages = 0;
  const loggedMistakes = { hifz: 0, tajweed: 0 };
  let gradeTotal = 0;
  let gradeCount = 0;
  let mistakes = 0;
  let mistakesCount = 0;
  const surahs = new Set();

  records.forEach((record) => {
    if (attendance[record.attendance] !== undefined) attendance[record.attendance] += 1;
    if (record.memorization?.surah) {
      memorizationAyahs += portionAyahs(record.memorization);
      memorizationSessions += 1;
      surahs.add(record.memorization.surah);
    }
    if (record.memorization?.surah) memorizationPages += portionPages(record.memorization).count;
    if (record.review?.surah) {
      reviewAyahs += portionAyahs(record.review);
      reviewSessions += 1;
      reviewPages += portionPages(record.review).count;
    }
    if (record.farReview?.surah) {
      farReviewAyahs += portionAyahs(record.farReview);
      farReviewSessions += 1;
      reviewPages += portionPages(record.farReview).count;
    }
    (record.mistakeLog || []).forEach((item) => { if (loggedMistakes[item.kind] !== undefined) loggedMistakes[item.kind] += 1; });
    [record.memorization?.grade, record.review?.grade, record.farReview?.grade].forEach((grade) => {
      if (GRADE_SCORE[grade]) { gradeTotal += GRADE_SCORE[grade]; gradeCount += 1; }
    });
    [record.memorization?.mistakes, record.review?.mistakes, record.farReview?.mistakes].forEach((value) => {
      if (isInt(value)) { mistakes += value; mistakesCount += 1; }
    });
  });

  const recorded = attendance.present + attendance.late + attendance.absent + attendance.excused;
  return {
    recordedSessions: recorded,
    attendance: { ...attendance, recorded, percent: percent(attendance.present + attendance.late, recorded) },
    memorization: { ayahs: memorizationAyahs, sessions: memorizationSessions, surahs: surahs.size, pages: memorizationPages },
    review: { ayahs: reviewAyahs, sessions: reviewSessions, pages: reviewPages },
    farReview: { ayahs: farReviewAyahs, sessions: farReviewSessions },
    loggedMistakes,
    // متوسط التقييم من 4 (null لو لا توجد تقييمات)
    averageGrade: gradeCount ? Math.round((gradeTotal / gradeCount) * 10) / 10 : null,
    gradedRecitations: gradeCount,
    averageMistakes: mistakesCount ? Math.round((mistakes / mistakesCount) * 10) / 10 : null,
  };
}

// متابعة الواجبات: المتابَعة فقط (done/partial/not_done) تدخل في نسبة الالتزام
function summarizeHomework(items, todayDay) {
  const counts = { assigned: items.length, done: 0, partial: 0, not_done: 0, pending: 0, overdue: 0 };
  items.forEach((item) => {
    counts[item.status] += 1;
    if (item.status === "pending" && item.dueDay < todayDay) counts.overdue += 1;
  });
  const checked = counts.done + counts.partial + counts.not_done;
  return { ...counts, checked, completionPercent: percent(counts.done + counts.partial * 0.5, checked) };
}

module.exports = {
  ATTENDANCE,
  ATTENDED,
  GRADES,
  GRADE_LABELS,
  ATTENDANCE_LABELS,
  assertAttendance,
  parseGrade,
  parsePortion,
  parseNote,
  parseMistakeLog,
  GRADE_SCORE,
  sessionDay,
  summarizeRecords,
  summarizeHomework,
  formatPortion,
  percent,
};
