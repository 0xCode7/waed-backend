// التحليلات (Phase 07): مقاييس من البيانات الفعلية فقط، تُجمع على الخادم بعد تطبيق نطاق الدور، مع مقارنة بالفترة السابقة.
// النطاق: الإدارة أو صلاحية analytics = المركز كله · المعلم/المشرف = حلقاتهم فقط. المالية فقط لمن يملك صلاحية finance.
// لا توجد «درجة معلم» مركبة: مؤشرات الإشراف والتطوير تُعرض كما هي بلا تجميع مضلل.
const Halaqa = require('../models/halaqaModel');
const Student = require('../models/studentModel');
const User = require('../models/userModel');
const FollowUp = require('../models/studentFollowUpModel');
const Homework = require('../models/homeworkModel');
const Award = require('../models/awardModel');
const Program = require('../models/programModel');
const { InitiativeEntry } = require('../models/initiativeModel');
const { ListeningAssignment, SupervisionVisit, FormResponse } = require('../models/educationalExpansionModel');
const catchAsync = require('../utils/catchAsync');
const AppError = require('../utils/appError');
const { hasPermission } = require('./authController');
const { sessionsInPeriod } = require('./educationController');
const { scopedHalaqaIds } = require('../utils/scope');
const { assertObjectId } = require('../utils/validation');
const { parsePeriod, addDays, daysBetween, dateFromDay, weekdayOf, today } = require('../utils/dates');
const { effectiveDays } = require('../utils/schedule');
const HalaqaReport = require('../models/halaqaReportModel');
const { portionAyahs } = require('../utils/quran');
const scoring = require('../utils/reportScoring');

const round1 = (n) => Math.round(n * 10) / 10;
const pct = (a, b) => (b ? round1((a / b) * 100) : null);
const cache = new Map();
const CACHE_MS = 60 * 1000;

const DEFINITIONS = {
  activeStudents: 'الطلاب النشطون حاليًا في الحلقات ضمن النطاق.',
  attendanceRate: '(حاضر + متأخر) ÷ (حاضر + متأخر + غائب) في الجلسات المكتملة. الغياب بعذر لا يدخل في النسبة.',
  sessionCompletion: 'الجلسات المكتملة ÷ كل الجلسات المفتوحة في الفترة.',
  memorizedAyahs: 'مجموع آيات الحفظ الجديد المسجلة في الجلسات المكتملة.',
  revisedAyahs: 'مجموع آيات المراجعة القريبة والبعيدة المسجلة.',
  averageScore: 'متوسط درجة التقرير التعليمي للسجلات التي لها بيانات (حسب الإصدار الساري وقت كل جلسة).',
  listeningCompletion: 'الواجبات التي اكتملت في الفترة ÷ الواجبات المسندة في الفترة (غير الملغاة).',
  corrections: 'طلبات تصحيح التقارير المفتوحة والمحلولة للجلسات في الفترة.',
  supervision: 'الزيارات الإشرافية في الفترة وإجراءات التحسين المفتوحة والمنجزة.',
  training: 'مشاركات المعلمين والمشرفين في البرامج التدريبية (الكل، غير مقيد بالفترة).',
  initiatives: 'المشاركات المعتمدة وعدد الطلاب المشاركين في الفترة.',
  awards: 'التكريمات المنشورة في الفترة.',
  finance: 'المستحق = مستحقات تاريخ استحقاقها في الفترة. المحصَّل = دفعات فعلية. المتأخرات كما في نهاية الفترة. ليست ربحًا.',
};

async function scopeOf(user, halaqaParam) {
  const centerWide = user.role === 'admin' || hasPermission(user, 'analytics');
  let ids = centerWide ? null : await scopedHalaqaIds(user);
  if (!centerWide && !['teacher', 'supervisor'].includes(user.role)) throw new AppError('ليس لديك صلاحية', 403);
  if (halaqaParam) {
    const id = assertObjectId(halaqaParam, 'الحلقة غير صحيحة');
    if (ids && !ids.some((x) => String(x) === id)) throw new AppError('الحلقة ليست ضمن صلاحياتك', 403);
    ids = [id];
  }
  const halaqas = await Halaqa.find({ ...(ids ? { _id: { $in: ids } } : { active: true }) }).select('name teacher supervisor days schedule createdAt').populate('teacher', 'name').lean();
  return { centerWide, halaqas, ids: halaqas.map((h) => h._id) };
}

// مقاييس فترة واحدة على مجموعة حلقات — استعلامات محدودة بالفترة والنطاق (بلا N+1)
async function periodMetrics(halaqaIds, from, to) {
  const sessions = await sessionsInPeriod({ halaqa: { $in: halaqaIds } }, from, to);
  const done = sessions.filter((s) => s.status !== 'open');
  const doneIds = done.map((s) => s._id);
  const sessionMap = new Map(done.map((s) => [String(s._id), s]));
  const start = dateFromDay(from); const end = dateFromDay(addDays(to, 1));
  const [records, homework, listeningAssigned, listeningDone, entries, awards, scoringSettings] = await Promise.all([
    doneIds.length ? FollowUp.find({ report: { $in: doneIds } }).select('report student attendance memorization review farReview overallGrade mistakeLog').lean() : [],
    doneIds.length ? Homework.find({ checkedSession: { $in: doneIds } }).select('student checkedSession status').lean() : [],
    ListeningAssignment.countDocuments({ halaqa: { $in: halaqaIds }, createdAt: { $gte: start, $lt: end }, cancelledAt: { $exists: false } }),
    ListeningAssignment.countDocuments({ halaqa: { $in: halaqaIds }, completedAt: { $gte: start, $lt: end } }),
    InitiativeEntry.find({ halaqa: { $in: halaqaIds }, status: 'approved', day: { $gte: from, $lte: to } }).select('student').lean(),
    Award.countDocuments({ status: 'published', publishedAt: { $gte: start, $lt: end }, $or: [{ halaqa: { $in: halaqaIds } }, { halaqa: null }] }),
    scoring.loadScoring(),
  ]);
  const hw = new Map();
  homework.forEach((h) => { const k = `${h.checkedSession}:${h.student}`; if (!hw.has(k)) hw.set(k, []); hw.get(k).push(h.status); });
  const count = (v) => records.filter((r) => r.attendance === v).length;
  const present = count('present'); const late = count('late'); const absent = count('absent'); const excused = count('excused');
  const scores = []; const byHalaqa = new Map();
  for (const r of records) {
    const session = sessionMap.get(String(r.report));
    const s = scoring.scoreRecord(r, hw.get(`${r.report}:${r.student}`) || [], scoring.versionAt(scoringSettings, session?.completedAt || session?.date));
    const key = String(session?.halaqa);
    if (!byHalaqa.has(key)) byHalaqa.set(key, { present: 0, late: 0, absent: 0, memorized: 0, scores: [] });
    const b = byHalaqa.get(key);
    if (r.attendance === 'present') b.present += 1; if (r.attendance === 'late') b.late += 1; if (r.attendance === 'absent') b.absent += 1;
    b.memorized += portionAyahs(r.memorization);
    if (s) { scores.push(s.score); b.scores.push(s.score); }
  }
  // سلسلة أسبوعية (بداية كل أسبوع من from)
  const weeks = [];
  for (let d = from; d <= to; d = addDays(d, 7)) weeks.push({ from: d, to: addDays(d, 6) > to ? to : addDays(d, 6) });
  const series = weeks.map((w) => {
    const ids = new Set(done.filter((s) => s.day >= w.from && s.day <= w.to).map((s) => String(s._id)));
    const rs = records.filter((r) => ids.has(String(r.report)));
    const att = rs.filter((r) => ['present', 'late'].includes(r.attendance)).length;
    const counted = rs.filter((r) => ['present', 'late', 'absent'].includes(r.attendance)).length;
    return { from: w.from, to: w.to, sessions: ids.size, attendanceRate: pct(att, counted), memorizedAyahs: rs.reduce((n, r) => n + portionAyahs(r.memorization), 0) };
  });
  return {
    sessions: { total: sessions.length, completed: done.length, completionRate: pct(done.length, sessions.length) },
    attendance: { present, late, absent, excused, rate: pct(present + late, present + late + absent) },
    memorizedAyahs: records.reduce((n, r) => n + portionAyahs(r.memorization), 0),
    revisedAyahs: records.reduce((n, r) => n + portionAyahs(r.review) + portionAyahs(r.farReview), 0),
    averageScore: scores.length ? round1(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
    corrections: { requested: done.filter((s) => s.correctionStatus === 'requested').length, resolved: done.filter((s) => s.correctionStatus === 'resolved').length },
    listening: { assigned: listeningAssigned, completed: listeningDone, completionRate: pct(listeningDone, listeningAssigned) },
    initiatives: { approvedEntries: entries.length, participants: new Set(entries.map((e) => String(e.student))).size },
    awards,
    series,
    byHalaqa,
  };
}

// GET /api/analytics/overview?from=&to=&halaqa=
exports.overview = catchAsync(async (req, res) => {
  const { from, to } = parsePeriod(req.query, { defaultDays: 30, maxDays: 366 });
  const key = `${req.user._id}:${req.user.role}:${(req.user.permissions || []).join(',')}:${from}:${to}:${req.query.halaqa || ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return res.json({ success: true, data: hit.data, cached: true });

  const scope = await scopeOf(req.user, req.query.halaqa);
  const len = daysBetween(from, to) + 1;
  const prev = { from: addDays(from, -len), to: addDays(from, -1) };
  const start = dateFromDay(from); const end = dateFromDay(addDays(to, 1));
  const teacherIds = [...new Set(scope.halaqas.map((h) => String(h.teacher?._id || h.teacher)).filter(Boolean))];
  const [current, previous, activeStudents, visits, evaluations, programs] = await Promise.all([
    periodMetrics(scope.ids, from, to),
    periodMetrics(scope.ids, prev.from, prev.to),
    Student.aggregate([{ $match: { halaqa: { $in: scope.ids }, active: true } }, { $group: { _id: '$halaqa', count: { $sum: 1 } } }]),
    SupervisionVisit.find({ $or: [{ halaqa: { $in: scope.ids } }, { teacher: { $in: teacherIds } }] }).select('teacher createdAt improvement').lean(),
    FormResponse.find({ respondent: { $in: teacherIds }, createdAt: { $gte: start, $lt: end } }).select('respondent').lean(),
    scope.centerWide ? Program.find({ 'contextualMembers.role': 'participant' }).select('contextualMembers').lean() : [],
  ]);
  const studentsBy = new Map(activeStudents.map((r) => [String(r._id), r.count]));
  const inPeriod = visits.filter((v) => v.createdAt >= start && v.createdAt < end);
  const actions = visits.flatMap((v) => v.improvement || []);
  const participants = programs.flatMap((p) => p.contextualMembers.filter((m) => m.role === 'participant'));
  const activeTeachers = await User.countDocuments({ _id: { $in: teacherIds }, active: true });

  // التزام التسجيل: أيام الحلقة المجدولة في الفترة (من يوم إنشائها لحد النهارده) مقابل الجلسات المسجلة فعلًا
  const recorded = await HalaqaReport.aggregate([
    { $match: { halaqa: { $in: scope.ids }, day: { $gte: from, $lte: to } } },
    { $group: { _id: '$halaqa', days: { $addToSet: '$day' } } },
  ]);
  const recordedBy = new Map(recorded.map((r) => [String(r._id), r.days.length]));
  const lastDay = to < today() ? to : today();
  const scheduledDays = (h) => {
    const days = effectiveDays(h);
    if (!days.length) return 0;
    const created = h.createdAt ? new Date(h.createdAt).toISOString().slice(0, 10) : from;
    let n = 0;
    for (let d = created > from ? created : from; d <= lastDay; d = addDays(d, 1)) if (days.includes(weekdayOf(d))) n += 1;
    return n;
  };
  const byHalaqa = scope.halaqas.map((h) => {
    const b = current.byHalaqa.get(String(h._id)) || { present: 0, late: 0, absent: 0, memorized: 0, scores: [] };
    return {
      id: h._id, name: h.name, teacher: h.teacher?.name || null, students: studentsBy.get(String(h._id)) || 0,
      attendanceRate: pct(b.present + b.late, b.present + b.late + b.absent), memorizedAyahs: b.memorized,
      averageScore: b.scores.length ? round1(b.scores.reduce((x, y) => x + y, 0) / b.scores.length) : null,
      sessions: recordedBy.get(String(h._id)) || 0, scheduled: scheduledDays(h),
      recordingRate: (() => { const sc = scheduledDays(h); return sc ? Math.min(100, pct(recordedBy.get(String(h._id)) || 0, sc)) : null; })(),
    };
  });
  const byTeacher = teacherIds.map((t) => {
    const mine = visits.filter((v) => String(v.teacher) === t);
    const acts = mine.flatMap((v) => v.improvement || []);
    return {
      id: t, name: scope.halaqas.find((h) => String(h.teacher?._id || h.teacher) === t)?.teacher?.name || null,
      halaqas: scope.halaqas.filter((h) => String(h.teacher?._id || h.teacher) === t).length,
      visits: mine.filter((v) => v.createdAt >= start && v.createdAt < end).length,
      evaluations: evaluations.filter((e) => String(e.respondent) === t).length,
      openActions: acts.filter((a) => a.status !== 'done').length, doneActions: acts.filter((a) => a.status === 'done').length,
    };
  });

  let finance = null;
  if (hasPermission(req.user, 'finance') && scope.centerWide && !req.query.halaqa) {
    const { helpers } = require('./financeController');
    const [nowF, prevF] = await Promise.all([helpers.buildReport({ from, to }), helpers.buildReport(prev)]);
    finance = { current: nowF.totals, previous: prevF.totals, currency: nowF.currency || null };
  }

  // WAED Live: جلسات مباشرة في الفترة ضمن النطاق (اجتماعات الطاقم على مستوى المركز فقط)
  const { LiveMeeting, LiveParticipation } = require('../models/liveMeetingModel');
  const liveFilter = { scheduledStart: { $gte: start, $lt: end }, ...(scope.centerWide && !req.query.halaqa ? {} : { halaqa: { $in: scope.ids } }) };
  const liveRows = await LiveMeeting.find(liveFilter).select('status type startedAt endedAt').lean();
  const held = liveRows.filter((m) => m.startedAt);
  const liveParts = held.length ? await LiveParticipation.aggregate([{ $match: { meeting: { $in: held.map((m) => m._id) } } }, { $group: { _id: null, people: { $sum: 1 }, seconds: { $sum: '$totalSeconds' }, disconnects: { $sum: '$disconnects' } } }]) : [];
  const live = {
    scheduled: liveRows.length, held: held.length, cancelled: liveRows.filter((m) => m.status === 'cancelled').length,
    minutes: Math.round(held.reduce((n, m) => n + ((m.endedAt || new Date()) - m.startedAt), 0) / 60000),
    participants: liveParts[0]?.people || 0, connectedMinutes: Math.round((liveParts[0]?.seconds || 0) / 60), disconnects: liveParts[0]?.disconnects || 0,
  };

  const strip = ({ byHalaqa: _b, ...rest }) => rest;
  const data = {
    period: { from, to }, previousPeriod: prev, scope: scope.centerWide ? 'center' : 'own',
    counts: { activeStudents: activeStudents.reduce((n, r) => n + r.count, 0), activeTeachers, halaqas: scope.halaqas.length },
    current: strip(current), previous: strip(previous),
    supervision: { visits: inPeriod.length, openActions: actions.filter((a) => a.status !== 'done').length, doneActions: actions.filter((a) => a.status === 'done').length, evaluations: evaluations.length },
    training: scope.centerWide ? { enrolled: participants.filter((m) => (m.status || 'enrolled') === 'enrolled').length, completed: participants.filter((m) => m.status === 'completed').length, withdrawn: participants.filter((m) => m.status === 'withdrawn').length } : null,
    byHalaqa, byTeacher: ['admin', 'supervisor'].includes(req.user.role) || scope.centerWide ? byTeacher : [],
    finance, live, definitions: DEFINITIONS,
  };
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), data });
  res.json({ success: true, data });
});
