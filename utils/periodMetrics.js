// مقاييس الفترة للطالب (Phase 07) — من الجلسات المكتملة والواجبات وواجبات الاستماع فقط.
// null = لا توجد بيانات (يختلف عن الصفر). المقارنة بالفترة السابقة تُعرض فقط حين تتوفر بيانات في الفترتين.
const FollowUp = require('../models/studentFollowUpModel');
const Homework = require('../models/homeworkModel');
const { ListeningAssignment } = require('../models/educationalExpansionModel');
const { sessionsInPeriod } = require('../controllers/educationController');
const { portionAyahs } = require('./quran');
const { addDays, daysBetween, dateFromDay } = require('./dates');
const scoring = require('./reportScoring');
const monthStats = require('./monthStats');

const round1 = (n) => Math.round(n * 10) / 10;
const avg = (list) => (list.length ? round1(list.reduce((a, b) => a + b, 0) / list.length) : null);

// يحسب مقاييس مجموعة طلاب دفعة واحدة (بلا N+1): students = [{ _id, halaqa }]
async function metricsFor(students, from, to) {
  const halaqas = [...new Set(students.map((s) => String(s.halaqa)).filter((x) => x && x !== 'null'))];
  const sessions = (await sessionsInPeriod({ halaqa: { $in: halaqas } }, from, to)).filter((s) => s.status !== 'open');
  const sessionIds = sessions.map((s) => s._id);
  const sessionMap = new Map(sessions.map((s) => [String(s._id), s]));
  const ids = students.map((s) => s._id);
  const [records, homework, listening, scoringSettings] = await Promise.all([
    sessionIds.length ? FollowUp.find({ report: { $in: sessionIds }, student: { $in: ids } }).select('report student attendance memorization review farReview overallGrade mistakeLog parentNote').lean() : [],
    sessionIds.length ? Homework.find({ student: { $in: ids }, checkedSession: { $in: sessionIds } }).select('student checkedSession status').lean() : [],
    ListeningAssignment.find({ student: { $in: ids }, $or: [{ createdAt: { $gte: dateFromDay(from), $lte: dateFromDay(addDays(to, 1)) } }, { completedAt: { $gte: dateFromDay(from), $lte: dateFromDay(addDays(to, 1)) } }] }).select('student createdAt completedAt cancelledAt').lean(),
    scoring.loadScoring(),
  ]);
  // تقييم اليوم (50 درجة): المتوسط والمستوى، مرات «فارس اليوم»، الفجر، والتأخير — زي التقرير الشهري في المركز
  const evaluation = new Map();
  for (const group of (await monthStats.statsFor(halaqas, from, to)).values()) {
    for (const [id, summary] of group.students) {
      if (!evaluation.has(id)) evaluation.set(id, { daily: summary.daily, knights: summary.knights, fajr: summary.fajr, late: summary.late });
    }
  }
  const by = (list, key = 'student') => list.reduce((m, x) => { const k = String(x[key]); if (!m.has(k)) m.set(k, []); m.get(k).push(x); return m; }, new Map());
  const recordsBy = by(records); const homeworkBy = by(homework); const listenBy = by(listening);
  const result = new Map();
  for (const s of students) {
    const rs = (recordsBy.get(String(s._id)) || []).sort((a, b) => String(sessionMap.get(String(a.report))?.day).localeCompare(String(sessionMap.get(String(b.report))?.day)));
    const count = (v) => rs.filter((r) => r.attendance === v).length;
    const present = count('present'); const late = count('late'); const absent = count('absent'); const excused = count('excused');
    const countable = present + late + absent;
    const hw = homeworkBy.get(String(s._id)) || [];
    const hwBySession = by(hw, 'checkedSession');
    const scores = rs.map((r) => {
      const session = sessionMap.get(String(r.report));
      const config = scoring.versionAt(scoringSettings, session?.completedAt || session?.date);
      return scoring.scoreRecord(r, (hwBySession.get(String(r.report)) || []).map((h) => h.status), config)?.score;
    }).filter((x) => x !== null && x !== undefined);
    const memo = rs.filter((r) => r.memorization?.surah);
    const rev = rs.filter((r) => r.review?.surah || r.farReview?.surah);
    const ls = listenBy.get(String(s._id)) || [];
    const inRange = (d) => d && new Date(d) >= dateFromDay(from) && new Date(d) <= dateFromDay(addDays(to, 1));
    result.set(String(s._id), {
      sessions: rs.length,
      attendance: { present, late, absent, excused, rate: countable ? round1(((present + late) / countable) * 100) : null },
      memorization: rs.length ? { ayahs: memo.reduce((n, r) => n + portionAyahs(r.memorization), 0), sessions: memo.length } : null,
      revision: rs.length ? { ayahs: rev.reduce((n, r) => n + portionAyahs(r.review) + portionAyahs(r.farReview), 0), sessions: rev.length } : null,
      score: scores.length ? { average: avg(scores), count: scores.length } : null,
      homework: hw.length ? { checked: hw.length, done: hw.filter((h) => h.status === 'done').length, partial: hw.filter((h) => h.status === 'partial').length, notDone: hw.filter((h) => h.status === 'not_done').length } : null,
      listening: ls.length ? { assigned: ls.filter((x) => inRange(x.createdAt) && !x.cancelledAt).length, completed: ls.filter((x) => inRange(x.completedAt)).length } : null,
      // ملاحظات المعلم الموجهة لولي الأمر فقط (الملاحظات الداخلية لا تدخل التقرير)
      evaluation: evaluation.get(String(s._id)) || null,
      comments: rs.filter((r) => r.parentNote).slice(-5).map((r) => ({ day: sessionMap.get(String(r.report))?.day, text: r.parentNote })),
    });
  }
  return result;
}

const previousRange = (from, to) => {
  const len = daysBetween(from, to) + 1;
  return { from: addDays(from, -len), to: addDays(from, -1) };
};

module.exports = { metricsFor, previousRange };
