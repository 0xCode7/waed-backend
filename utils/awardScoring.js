// ترشيح التكريم (فارس الحلقة / فارس الشهر) — دوال نقية بدون قاعدة بيانات علشان تتختبر بأرقام متوقعة.
// القواعد:
//  - المدخلات من الجلسات المكتملة فقط (يمررها الـcontroller).
//  - الحفظ والمراجعة يُقاسان نسبةً لأفضل طالب في نفس الحلقة ونفس الفترة (عدالة بين المستويات والحلقات).
//  - المعيار بلا بيانات للطالب يُستبعد ويُعاد توزيع الأوزان على الباقي (البيانات الناقصة ليست سلبية).
//  - أقل من minSessions جلسة مسجلة = غير مؤهل (مع السبب).
//  - التعادل: الحضور ثم التقييم ثم الواجبات؛ لو استمر التعادل → tie: true ويختار المسؤول يدويًا.
const { portionAyahs } = require("./quran");

const CRITERIA = ["attendance", "memorization", "review", "grades", "homework"];
const CRITERIA_LABELS = {
  attendance: "الحضور",
  memorization: "الحفظ الجديد",
  review: "المراجعة",
  grades: "التقييمات",
  homework: "الواجبات",
};
// قيم بداية واضحة وقابلة للتعديل من الإدارة/شؤون الطلاب (تظهر في الواجهة)
const DEFAULT_CRITERIA = Object.freeze({
  weights: Object.freeze({ attendance: 30, memorization: 25, review: 15, grades: 20, homework: 10 }),
  minSessions: 3,
});
const GRADE_SCORE = { excellent: 4, very_good: 3, good: 2, weak: 1.5, repeat: 1 };
const ATTENDED = ["present", "late"];

const round1 = (value) => Math.round(value * 10) / 10;

// التحقق من إعدادات المعايير (للحفظ) — يرجع نسخة نظيفة أو يرمي رسالة عربية
function normalizeCriteria(input = {}) {
  const weights = {};
  CRITERIA.forEach((key) => {
    const value = input.weights?.[key] === undefined ? DEFAULT_CRITERIA.weights[key] : Number(input.weights[key]);
    if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error(`وزن «${CRITERIA_LABELS[key]}» يجب أن يكون من 0 إلى 100`);
    weights[key] = Math.round(value);
  });
  if (!CRITERIA.some((key) => weights[key] > 0)) throw new Error("يجب أن يكون لمعيار واحد على الأقل وزن أكبر من صفر");
  const minSessions = input.minSessions === undefined ? DEFAULT_CRITERIA.minSessions : Number(input.minSessions);
  if (!Number.isInteger(minSessions) || minSessions < 1 || minSessions > 60) throw new Error("الحد الأدنى للجلسات يجب أن يكون من 1 إلى 60");
  return { weights, minSessions };
}

// مؤشرات طالب واحد من سجلاته (متابعات) وواجباته المتابَعة
function studentMetrics(records = [], homework = []) {
  const recorded = records.filter((r) => r.attendance).length;
  const attended = records.filter((r) => ATTENDED.includes(r.attendance)).length;
  let memAyahs = 0; let memSessions = 0; let revAyahs = 0; let revSessions = 0;
  const grades = [];
  records.forEach((r) => {
    if (r.memorization?.surah) { memAyahs += portionAyahs(r.memorization); memSessions += 1; }
    if (r.review?.surah) { revAyahs += portionAyahs(r.review); revSessions += 1; }
    [r.overallGrade, r.memorization?.grade, r.review?.grade].forEach((g) => { if (GRADE_SCORE[g]) grades.push(GRADE_SCORE[g]); });
  });
  const checked = homework.filter((h) => ["done", "partial", "not_done"].includes(h.status));
  const done = checked.filter((h) => h.status === "done").length;
  const partial = checked.filter((h) => h.status === "partial").length;
  return {
    recorded, attended,
    attendanceRate: recorded ? attended / recorded : null,
    memAyahs, memSessions, revAyahs, revSessions,
    gradeAvg: grades.length ? grades.reduce((a, b) => a + b, 0) / grades.length : null,
    gradeCount: grades.length,
    homeworkChecked: checked.length, homeworkDone: done, homeworkPartial: partial,
    homeworkRate: checked.length ? (done + partial * 0.5) / checked.length : null,
  };
}

// تقييم مجموعة (حلقة واحدة). students: [{ id, name, ... }]، recordsBy/homeworkBy: Map(studentId → [])
function scoreGroup(students, recordsBy, homeworkBy, criteria = DEFAULT_CRITERIA) {
  const { weights, minSessions } = normalizeCriteria(criteria);
  const metrics = students.map((student) => ({
    student, m: studentMetrics(recordsBy.get(String(student.id)) || [], homeworkBy.get(String(student.id)) || []),
  }));
  const maxMem = Math.max(0, ...metrics.map((x) => x.m.memAyahs));
  const maxRev = Math.max(0, ...metrics.map((x) => x.m.revAyahs));

  return metrics.map(({ student, m }) => {
    const values = {
      attendance: m.attendanceRate,
      memorization: m.memSessions && maxMem > 0 ? m.memAyahs / maxMem : null,
      review: m.revSessions && maxRev > 0 ? m.revAyahs / maxRev : null,
      grades: m.gradeAvg === null ? null : m.gradeAvg / 4,
      homework: m.homeworkRate,
    };
    const used = CRITERIA.filter((key) => weights[key] > 0 && values[key] !== null);
    const totalWeight = used.reduce((sum, key) => sum + weights[key], 0);
    const breakdown = CRITERIA.map((key) => ({
      key, label: CRITERIA_LABELS[key], weight: weights[key],
      value: values[key] === null ? null : round1(values[key] * 100),
      effectiveWeight: used.includes(key) && totalWeight ? round1((weights[key] / totalWeight) * 100) : 0,
      points: used.includes(key) && totalWeight ? round1((weights[key] / totalWeight) * values[key] * 100) : 0,
      counted: used.includes(key),
    }));
    const score = totalWeight ? round1(used.reduce((sum, key) => sum + weights[key] * values[key], 0) / totalWeight * 100) : null;

    const reasons = [];
    if (m.recorded) reasons.push(`حضر ${m.attended} من ${m.recorded} جلسة مسجلة (${Math.round(m.attendanceRate * 100)}%)`);
    if (m.memSessions) reasons.push(`حفظ ${m.memAyahs} آية في ${m.memSessions} جلسة`);
    if (m.revSessions) reasons.push(`راجع ${m.revAyahs} آية في ${m.revSessions} جلسة`);
    if (m.gradeCount) reasons.push(`متوسط التقييم ${round1(m.gradeAvg)} من 4 (${m.gradeCount} تقييم)`);
    if (m.homeworkChecked) reasons.push(`أنجز ${m.homeworkDone} من ${m.homeworkChecked} واجبات متابَعة${m.homeworkPartial ? ` (وجزئيًا ${m.homeworkPartial})` : ""}`);
    CRITERIA.filter((key) => weights[key] > 0 && values[key] === null)
      .forEach((key) => reasons.push(`لا توجد بيانات «${CRITERIA_LABELS[key]}» — لم يُحتسب المعيار ولم يؤثر سلبًا`));

    let ineligibleReason = null;
    if (m.recorded < minSessions) ineligibleReason = `سُجّل له ${m.recorded} جلسة فقط، والحد الأدنى ${minSessions}`;
    else if (score === null) ineligibleReason = "لا توجد بيانات كافية للتقييم";

    return {
      student, score, breakdown, reasons,
      metrics: {
        recorded: m.recorded, attended: m.attended,
        attendanceRate: m.attendanceRate === null ? null : round1(m.attendanceRate * 100),
        memAyahs: m.memAyahs, revAyahs: m.revAyahs,
        gradeAvg: m.gradeAvg === null ? null : round1(m.gradeAvg),
        homeworkRate: m.homeworkRate === null ? null : round1(m.homeworkRate * 100),
      },
      eligible: !ineligibleReason,
      ineligibleReason,
    };
  });
}

const tieKeys = (c) => [c.score ?? -1, c.metrics.attendanceRate ?? -1, c.metrics.gradeAvg ?? -1, c.metrics.homeworkRate ?? -1];

// ترتيب المؤهلين + علامة التعادل الكامل؛ غير المؤهلين في قائمة منفصلة
function rank(candidates) {
  const eligible = candidates.filter((c) => c.eligible);
  const ineligible = candidates.filter((c) => !c.eligible);
  eligible.sort((a, b) => {
    const ka = tieKeys(a); const kb = tieKeys(b);
    for (let i = 0; i < ka.length; i += 1) if (ka[i] !== kb[i]) return kb[i] - ka[i];
    return String(a.student.name || "").localeCompare(String(b.student.name || ""), "ar");
  });
  const key = (c) => tieKeys(c).join("|");
  const counts = new Map();
  eligible.forEach((c) => counts.set(key(c), (counts.get(key(c)) || 0) + 1));
  let position = 0;
  let previous = null;
  eligible.forEach((c, index) => {
    if (key(c) !== previous) position = index + 1;
    previous = key(c);
    c.rank = position;
    c.tie = counts.get(key(c)) > 1;
    // تعادل في الدرجة فقط (وحُسم بمعايير التعادل)
    c.tieBroken = !c.tie && eligible.some((o) => o !== c && o.score === c.score);
  });
  const topTie = eligible.length > 1 && eligible[0].tie;
  return { candidates: eligible, ineligible, topTie };
}

module.exports = {
  CRITERIA, CRITERIA_LABELS, DEFAULT_CRITERIA, GRADE_SCORE, normalizeCriteria, studentMetrics, scoreGroup, rank,
};
