// ملخصات الحفظ والحضور للطالب من سجلات المتابعة (records مرتبة من الأحدث للأقدم ومعاها report)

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
  const lastRecited = records.find((item) => item.newMemorization);
  const lastRated = records.find((item) => item.recitationRating);

  return {
    memorizedJuz: typeof student.memorizedJuz === "number" ? student.memorizedJuz : null,
    level: student.level || null,
    currentMemorization: latest?.newMemorization || null,
    revision: latest?.revision || null,
    reviewJuz: withRevision.length
      ? Math.round(withRevision.reduce((sum, item) => sum + item.revisionJuz, 0) * 100) / 100
      : null,
    recitationsThisMonth: thisMonth.filter((item) => item.newMemorization || item.revision).length,
    lastRating: lastRated?.recitationRating || null,
    lastRecitation: lastRecited
      ? { date: lastRecited.report.date, surah: lastRecited.newMemorization }
      : null,
  };
}

module.exports = { summarizeAttendance, summarizeProgress };
