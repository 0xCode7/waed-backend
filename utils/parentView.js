// ما يراه ولي الأمر من سجلات المتابعة — Allowlist صريحة.
// الملاحظات الداخلية (teacherNotes للطالب، generalNotes للجلسة، teacherNote للواجب) لا تُرسل لولي الأمر أبدًا.
// الملاحظة الموجهة لولي الأمر حقل مستقل صريح: parentNote. أي حقل جديد لا يصل لولي الأمر إلا بإضافته هنا.
const { dayOf } = require("./dates");

const PARENT_FOLLOW_UP_FIELDS = [
  "attendance",
  // Phase 01 (منظم)
  "memorization",
  "review",
  "farReview",
  // أخطاء الحفظ/التجويد المرتبطة بالآيات (تغذية راجعة تعليمية موجهة للطالب وولي الأمر)
  "mistakeLog",
  "overallGrade",
  "parentNote",
  // ما اختار المعلم مشاركته مع ولي الأمر من تقييم اليوم (ملاحظة السلوك / التقييم الكامل)
  "sharedWithParent",
  // حقول قديمة
  "newMemorization",
  "revision",
  "revisionJuz",
  "recitationRating",
  "behaviorRating",
  "homework",
];

function toParentFollowUp(followUp) {
  if (!followUp) return null;
  const source = typeof followUp.toObject === "function" ? followUp.toObject() : followUp;
  const report = source.report && typeof source.report === "object" ? source.report : null;
  const result = { id: source._id };
  PARENT_FOLLOW_UP_FIELDS.forEach((field) => {
    if (source[field] !== undefined && source[field] !== null && source[field] !== "") result[field] = source[field];
  });
  if (report) {
    result.date = report.date || null;
    result.day = report.day || (report.date ? dayOf(report.date) : null);
    result.topic = report.generalTopic || null;
    result.halaqa = report.halaqa && typeof report.halaqa === "object" ? report.halaqa.name || null : null;
    result.teacher = report.teacher && typeof report.teacher === "object" ? report.teacher.name || null : null;
  }
  return result;
}

// الاشتراك لولي الأمر: بدون ملاحظات الإدارة على الاشتراك أو الدفعات
function toParentSubscription(summary) {
  if (!summary) return null;
  const { notes, history = [], lastPayment, ...rest } = summary;
  const strip = (payment) => {
    if (!payment) return null;
    const { notes: paymentNotes, ...visible } = payment;
    return visible;
  };
  return { ...rest, lastPayment: strip(lastPayment), history: history.map(strip) };
}

// الواجب لولي الأمر: بدون ملاحظة المعلم الداخلية ولا بيانات من أسنده
function toParentHomework(item) {
  if (!item) return null;
  return {
    id: item._id,
    type: item.type,
    portion: item.portion?.surah ? { surah: item.portion.surah, fromAyah: item.portion.fromAyah, toAyah: item.portion.toAyah, ...(item.portion.toSurah ? { toSurah: item.portion.toSurah } : {}), ...(item.portion.extra?.length ? { extra: item.portion.extra.map(({ surah, fromAyah, toAyah, toSurah }) => ({ surah, fromAyah, toAyah, ...(toSurah ? { toSurah } : {}) })) } : {}) } : null,
    description: item.description || null,
    dueDay: item.dueDay,
    status: item.status,
    checkedAt: item.checkedAt || null,
    // إبلاغ الطالب/ولي الأمر بالإنجاز (منفصل عن متابعة المعلم)
    selfDoneAt: item.selfDoneAt || null,
    selfDoneBy: item.selfDoneBy || null,
  };
}

module.exports = { PARENT_FOLLOW_UP_FIELDS, toParentFollowUp, toParentSubscription, toParentHomework };
