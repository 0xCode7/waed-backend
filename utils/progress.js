// ملخصات الحفظ والحضور للطالب من سجلات المتابعة (records مرتبة من الأحدث للأقدم ومعاها report)
// تدعم الحقول المنظمة (Phase 01: memorization/review) والحقول النصية القديمة معًا.
const { formatPortion, portionAyahs } = require("./quran");

const GRADE_LABELS = { excellent: "ممتاز", very_good: "جيد جدًا", good: "جيد", weak: "ضعيف", repeat: "يحتاج إعادة" };
const memorizationText = (item) => formatPortion(item.memorization) || item.newMemorization || null;
const reviewText = (item) => formatPortion(item.review) || item.revision || null;
const ratingText = (item) => GRADE_LABELS[item.memorization?.grade] || GRADE_LABELS[item.review?.grade] || item.recitationRating || null;

function summarizeAttendance(records) {
  const count = (status) => records.filter((item) => item.attendance === status).length;
  const present = count("present");
  const late = count("late");
  const absent = count("absent");
  const excused = count("excused");
  const recorded = present + late + absent + excused;
  const percent = recorded ? Math.round(((present + late) / recorded) * 100) : null;
  return { present, late, absent, excused, recorded, percent };
}

const sameMonth = (value, now) => {
  const date = new Date(value);
  return date.getMonth() === now.getMonth() && date.getFullYear() === now.getFullYear();
};

function summarizeProgress(student, records, now = new Date()) {
  const latest = records[0] || null;
  const thisMonth = records.filter((item) => sameMonth(item.report.date, now));
  const withRevision = thisMonth.filter((item) => typeof item.revisionJuz === "number");
  const lastRecited = records.find((item) => memorizationText(item));
  const lastRated = records.find((item) => ratingText(item));
  const ayahsThisMonth = (field) => thisMonth.reduce((sum, item) => sum + portionAyahs(item[field]), 0);

  return {
    memorizedJuz: typeof student.memorizedJuz === "number" ? student.memorizedJuz : null,
    level: student.level || null,
    currentMemorization: latest ? memorizationText(latest) : null,
    revision: latest ? reviewText(latest) : null,
    reviewJuz: withRevision.length
      ? Math.round(withRevision.reduce((sum, item) => sum + item.revisionJuz, 0) * 100) / 100
      : null,
    recitationsThisMonth: thisMonth.filter((item) => memorizationText(item) || reviewText(item)).length,
    // عدد الآيات المسجلة هذا الشهر (من المتابعات المنظمة فقط)
    memorizedAyahsThisMonth: ayahsThisMonth("memorization"),
    reviewedAyahsThisMonth: ayahsThisMonth("review"),
    lastRating: lastRated ? ratingText(lastRated) : null,
    lastRecitation: lastRecited
      ? { date: lastRecited.report.date, surah: memorizationText(lastRecited) }
      : null,
  };
}

module.exports = { summarizeAttendance, summarizeProgress };
