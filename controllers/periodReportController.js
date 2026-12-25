// التقارير الدورية للطالب (Phase 07): توليد يدوي أو عبر الأتمتة، مسودة للطاقم ثم نشر للأسرة مع إشعار.
// النطاق: الإدارة الكل · المعلم/المشرف حلقاتهم · ولي الأمر المنشور لأبنائه · الطالب المنشور له.
const PeriodReport = require('../models/periodReportModel');
const Student = require('../models/studentModel');
const Halaqa = require('../models/halaqaModel');
const catchAsync = require('../utils/catchAsync');
const AppError = require('../utils/appError');
const audit = require('../utils/audit');
const { notify } = require('../utils/notify');
const { assertObjectId } = require('../utils/validation');
const { scopedHalaqaIds } = require('../utils/scope');
const { parsePeriod, daysBetween } = require('../utils/dates');
const { pageParams, paginate } = require('../utils/paginate');
const { metricsFor, previousRange } = require('../utils/periodMetrics');
const scoring = require('../utils/reportScoring');

const STAFF = ['admin', 'teacher', 'supervisor'];
const MAX_STUDENTS = 300;
const kindOf = (from, to) => { const d = daysBetween(from, to) + 1; return d === 7 ? 'weekly' : d >= 28 && d <= 31 ? 'monthly' : 'custom'; };

async function readScope(user) {
  if (user.role === 'admin') return {};
  if (user.role === 'teacher' || user.role === 'supervisor') return { halaqa: { $in: await scopedHalaqaIds(user) } };
  if (user.role === 'parent') return { status: 'published', student: { $in: await Student.find({ parent: user._id }).distinct('_id') } };
  if (user.role === 'student') return { status: 'published', student: { $in: await Student.find({ userAccount: user._id }).distinct('_id') } };
  throw new AppError('ليس لديك صلاحية', 403);
}

// الدرجة التعليمية لا تظهر للأسرة إلا إذا فعّلتها الإدارة
async function viewFor(user, reports) {
  const family = !STAFF.includes(user.role);
  const hideScore = family && !(await scoring.loadScoring()).visibleToFamily;
  return reports.map((r) => {
    const strip = (m) => (m && hideScore ? { ...m, score: undefined } : m);
    return { ...r, metrics: strip(r.metrics), previous: strip(r.previous), generatedBy: family ? undefined : r.generatedBy };
  });
}

// توليد (أو تحديث) تقارير فترة لطلاب — يستخدمه المسار اليدوي ومحرك الأتمتة
async function generate({ students, from, to, user, source = 'manual', publish = false }) {
  const prev = previousRange(from, to);
  const [now, before] = await Promise.all([metricsFor(students, from, to), metricsFor(students, prev.from, prev.to)]);
  const rows = [];
  for (const s of students) {
    const metrics = now.get(String(s._id));
    const previous = before.get(String(s._id));
    const report = await PeriodReport.findOneAndUpdate(
      { student: s._id, from, to },
      { $set: { halaqa: s.halaqa || null, kind: kindOf(from, to), metrics, previous: previous?.sessions ? previous : null, source, generatedBy: user?._id, generatedAt: new Date() } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    );
    rows.push(report);
  }
  if (publish) await publishMany(rows.filter((r) => r.status !== 'published'), user);
  return rows;
}

async function publishMany(reports, user) {
  if (!reports.length) return;
  const now = new Date();
  await PeriodReport.updateMany({ _id: { $in: reports.map((r) => r._id) }, status: 'draft' }, { $set: { status: 'published', publishedAt: now, publishedBy: user?._id } });
  const students = await Student.find({ _id: { $in: reports.map((r) => r.student) } }).select('fullName parent userAccount').lean();
  const byId = new Map(students.map((s) => [String(s._id), s]));
  await notify(reports.flatMap((r) => {
    const s = byId.get(String(r.student));
    if (!s) return [];
    const title = `التقرير الدوري لـ ${s.fullName} متاح`;
    const body = `الفترة من ${r.from} إلى ${r.to}`;
    return [
      s.parent && { user: s.parent, type: 'period_report', key: `period:${r._id}:parent`, title, body, link: `/dashboard/period-reports/${r._id}` },
      s.userAccount && { user: s.userAccount, type: 'period_report', key: `period:${r._id}:student`, title: 'تقريرك الدوري متاح', body, link: `/dashboard/period-reports/${r._id}` },
    ].filter(Boolean);
  }));
}

// POST /api/period-reports/generate { halaqa? | students?, from, to, publish? } — الطاقم ضمن نطاقه
exports.generateReports = catchAsync(async (req, res) => {
  const b = req.body || {};
  const { from, to } = parsePeriod(b, { defaultDays: 7, maxDays: 92 });
  const allowed = req.user.role === 'admin' ? null : (await scopedHalaqaIds(req.user)).map(String);
  let students;
  if (Array.isArray(b.students) && b.students.length) {
    const ids = [...new Set(b.students.map((id) => assertObjectId(String(id), 'الطالب غير صحيح')))];
    if (ids.length > MAX_STUDENTS) throw new AppError('عدد الطلاب أكبر من المسموح', 400);
    students = await Student.find({ _id: { $in: ids } }).select('halaqa').lean();
    if (students.length !== ids.length) throw new AppError('أحد الطلاب غير موجود', 400);
  } else if (b.halaqa) {
    const halaqa = assertObjectId(String(b.halaqa), 'الحلقة غير صحيحة');
    if (allowed && !allowed.includes(String(halaqa))) throw new AppError('الحلقة ليست ضمن صلاحياتك', 403);
    if (!(await Halaqa.exists({ _id: halaqa }))) throw new AppError('الحلقة غير موجودة', 404);
    students = await Student.find({ halaqa, active: true }).select('halaqa').limit(MAX_STUDENTS).lean();
  } else throw new AppError('اختر حلقة أو طلابًا', 400);
  if (!students.length) throw new AppError('لا يوجد طلاب نشطون', 400);
  if (allowed && students.some((s) => !allowed.includes(String(s.halaqa)))) throw new AppError('أحد الطلاب ليس ضمن حلقاتك', 403);
  const rows = await generate({ students, from, to, user: req.user, publish: b.publish === true });
  await audit.record(req.user, { action: 'period_report.generate', entity: { type: 'period_report', label: `${from} → ${to}` }, summary: `توليد ${rows.length} تقرير دوري`, meta: { from, to, publish: b.publish === true } });
  res.status(201).json({ success: true, data: { count: rows.length, from, to, ids: rows.map((r) => r._id) } });
});

// GET /api/period-reports?student=&halaqa=&status=&page=&limit=
exports.listReports = catchAsync(async (req, res) => {
  const filter = await readScope(req.user);
  if (typeof req.query.student === 'string' && req.query.student) {
    const id = assertObjectId(req.query.student, 'الطالب غير صحيح');
    filter.student = filter.student ? { $in: filter.student.$in.filter((x) => String(x) === id) } : id;
  }
  if (typeof req.query.halaqa === 'string' && req.query.halaqa) {
    const id = assertObjectId(req.query.halaqa, 'الحلقة غير صحيحة');
    filter.halaqa = filter.halaqa ? { $in: filter.halaqa.$in.filter((x) => String(x) === id) } : id;
  }
  if (STAFF.includes(req.user.role) && ['draft', 'published'].includes(req.query.status)) filter.status = req.query.status;
  const result = await paginate(PeriodReport, filter, pageParams(req.query), { sort: { to: -1, _id: -1 }, buildQuery: (q) => q.populate('student', 'fullName gender').populate('halaqa', 'name') });
  res.json({ success: true, data: await viewFor(req.user, result.data), pagination: result.pagination });
});

// GET /api/period-reports/:id
exports.getReport = catchAsync(async (req, res) => {
  const report = await PeriodReport.findOne({ _id: assertObjectId(req.params.id, 'التقرير غير موجود'), ...(await readScope(req.user)) }).populate('student', 'fullName gender').populate('halaqa', 'name').lean();
  if (!report) throw new AppError('التقرير غير موجود أو ليس ضمن صلاحياتك', 404);
  res.json({ success: true, data: (await viewFor(req.user, [report]))[0] });
});

// PATCH /api/period-reports/:id { teacherComment?, publish? } — الطاقم ضمن نطاقه
exports.updateReport = catchAsync(async (req, res) => {
  const report = await PeriodReport.findOne({ _id: assertObjectId(req.params.id, 'التقرير غير موجود'), ...(await readScope(req.user)) });
  if (!report) throw new AppError('التقرير غير موجود أو ليس ضمن صلاحياتك', 404);
  const b = req.body || {};
  if (b.teacherComment !== undefined) {
    if (b.teacherComment !== null && typeof b.teacherComment !== 'string') throw new AppError('التعليق غير صحيح', 400);
    const text = (b.teacherComment || '').trim();
    if (text.length > 1000) throw new AppError('التعليق بحد أقصى 1000 حرف', 400);
    report.teacherComment = text || undefined;
  }
  await report.save();
  if (b.publish === true && report.status === 'draft') await publishMany([report], req.user);
  const fresh = await PeriodReport.findById(report._id).populate('student', 'fullName gender').populate('halaqa', 'name').lean();
  res.json({ success: true, data: (await viewFor(req.user, [fresh]))[0] });
});

module.exports.generate = generate;
module.exports.publishMany = publishMany;
