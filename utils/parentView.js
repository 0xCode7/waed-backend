// ما يراه ولي الأمر من سجلات المتابعة — Allowlist صريحة.
// الملاحظات (teacherNotes / generalNotes) غير مصنفة حاليًا وقد تكون داخلية، فلا تُرسل لولي الأمر أبدًا
// حتى يُصمم نموذج الملاحظات المعتمد في Phase 01. الملاحظات نفسها محفوظة كما هي ولم تُحذف.

const PARENT_FOLLOW_UP_FIELDS = [
  "attendance",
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

module.exports = { PARENT_FOLLOW_UP_FIELDS, toParentFollowUp, toParentSubscription };
