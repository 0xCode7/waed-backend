// إجراءات الأتمتة (Phase 07): كل إجراء يبني سياق الحدث من قاعدة البيانات، يطبق الشروط، ثم ينفذ أو يحاكي (dryRun).
// المستلمون يُشتقون من علاقات الحدث فقط (معلم/مشرف الحلقة، أولياء أمور طلاب الحدث...) — لا أحد خارج النطاق.
const User = require('../models/userModel');
const Halaqa = require('../models/halaqaModel');
const Student = require('../models/studentModel');
const HalaqaReport = require('../models/halaqaReportModel');
const FollowUp = require('../models/studentFollowUpModel');
const { ListeningAssignment, SupervisionVisit } = require('../models/educationalExpansionModel');
const { notify } = require('./notify');

const TITLES = { halaqa_knight: 'فارس الحلقة', month_knight: 'فارس الشهر', first_attendee: 'أول الحاضرين' };
const sid = (x) => String(x?._id || x || '');

async function contextOf(event, p) {
  const ctx = { students: [], links: {} };
  const halaqaDoc = async (id) => (id ? Halaqa.findById(id).select('name teacher supervisor active').lean() : null);
  const studentsBy = (filter) => Student.find({ ...filter, active: true }).select('fullName parent userAccount halaqa').lean();
  if (['session.completed', 'attendance.recorded', 'report.correction_requested', 'report.corrected'].includes(event)) {
    const session = await HalaqaReport.findById(p.session).select('halaqa day').lean();
    if (!session) return null;
    ctx.halaqa = await halaqaDoc(session.halaqa);
    ctx.day = session.day;
    const records = await FollowUp.find({ report: session._id }).select('student attendance').lean();
    const att = new Map(records.map((r) => [sid(r.student), r.attendance]));
    ctx.students = (await studentsBy({ _id: { $in: records.map((r) => r.student) } })).map((s) => ({ ...s, attendance: att.get(sid(s._id)) }));
    ctx.link = `/dashboard/sessions/${session._id}`;
  } else if (event === 'listening.completed') {
    const a = await ListeningAssignment.findById(p.assignment).select('student halaqa').lean();
    if (!a) return null;
    ctx.halaqa = await halaqaDoc(a.halaqa);
    ctx.students = await studentsBy({ _id: a.student });
    ctx.link = '/dashboard/education?tab=listening';
  } else if (event === 'improvement.completed') {
    const v = await SupervisionVisit.findById(p.visit).select('halaqa teacher supervisor').lean();
    if (!v) return null;
    ctx.halaqa = await halaqaDoc(v.halaqa);
    ctx.people = { teacher: v.teacher, supervisor: v.supervisor };
    ctx.link = '/dashboard/education?tab=development';
  } else if (event === 'training.completed') {
    ctx.people = { trainee: p.user };
    ctx.link = '/dashboard/education?tab=development';
  } else if (event === 'initiative.entry_approved' || event === 'initiative.ended') {
    ctx.initiative = p.initiative;
    if (p.student) ctx.students = await studentsBy({ _id: p.student });
    ctx.link = `/dashboard/initiatives/${p.initiative}`;
  } else if (event === 'award.published') {
    ctx.halaqa = await halaqaDoc(p.halaqa);
    ctx.awardType = p.type;
    ctx.link = '/dashboard/awards/history';
  } else if (event.startsWith('schedule.')) {
    ctx.period = p.period;
    ctx.link = '/dashboard/analytics';
  }
  return ctx;
}

function matches(conditions, ctx) {
  if (conditions.halaqas?.length && ctx.halaqa && !conditions.halaqas.includes(sid(ctx.halaqa._id))) return false;
  if (conditions.halaqas?.length && !ctx.halaqa && !ctx.period) return false;
  if (conditions.initiatives?.length && !conditions.initiatives.includes(sid(ctx.initiative))) return false;
  if (conditions.awardTypes?.length && !conditions.awardTypes.includes(ctx.awardType)) return false;
  if (conditions.minAbsent && ctx.students.filter((s) => s.attendance === 'absent').length < conditions.minAbsent) return false;
  return true;
}

const targetStudents = (conditions, ctx, fallback) => {
  const allowed = conditions.attendance || fallback;
  return allowed ? ctx.students.filter((s) => allowed.includes(s.attendance)) : ctx.students;
};

const render = (template, values) => (template || '').replace(/\{(halaqa|day|student)\}/g, (_, k) => values[k] ?? '');

async function notifyAction({ rule, ctx, run, dryRun, task = false }) {
  const { recipients, title, body } = rule.config;
  const values = { halaqa: ctx.halaqa?.name || '', day: ctx.day || ctx.period?.to || '' };
  const entries = [];
  const staff = async () => {
    const ids = new Set();
    if (recipients.includes('teacher')) [ctx.halaqa?.teacher, ctx.people?.teacher].filter(Boolean).forEach((x) => ids.add(sid(x)));
    if (recipients.includes('supervisor')) [ctx.halaqa?.supervisor, ctx.people?.supervisor].filter(Boolean).forEach((x) => ids.add(sid(x)));
    if (recipients.includes('trainee') && ctx.people?.trainee) ids.add(sid(ctx.people.trainee));
    const roles = [recipients.includes('admins') && 'admin', recipients.includes('teachers') && 'teacher', recipients.includes('supervisors') && 'supervisor'].filter(Boolean);
    if (roles.length) (await User.find({ role: { $in: roles }, active: true }).select('_id').lean()).forEach((u) => ids.add(sid(u._id)));
    return [...ids];
  };
  const students = targetStudents(rule.conditions, ctx);
  const summaryValues = { ...values, student: students.length === 1 ? students[0].fullName : `${students.length} طالب` };
  for (const user of await staff()) {
    entries.push({ user, type: 'automation', key: `auto:${run._id}:${user}`, title: (task ? 'مهمة متابعة: ' : '') + render(title, summaryValues), body: render(body, summaryValues) || undefined, link: ctx.link });
  }
  // الأسرة: إشعار مستقل لكل طالب لولي أمره/حسابه فقط — لا يرى أحد بيانات طالب آخر
  for (const s of students) {
    const v = { ...values, student: s.fullName };
    if (recipients.includes('parents') && s.parent) entries.push({ user: s.parent, type: 'automation', key: `auto:${run._id}:${sid(s.parent)}:${sid(s._id)}`, title: render(title, v), body: render(body, v) || undefined, link: `/dashboard/children/${s._id}` });
    if (recipients.includes('students') && s.userAccount) entries.push({ user: s.userAccount, type: 'automation', key: `auto:${run._id}:${sid(s.userAccount)}:${sid(s._id)}`, title: render(title, v), body: render(body, v) || undefined, link: '/dashboard' });
  }
  if (dryRun) return { recipients: entries.length };
  return { notified: await notify(entries), recipients: entries.length };
}

async function listeningAction({ rule, ctx, run, dryRun }) {
  const students = targetStudents(rule.conditions, ctx, ['present', 'late']);
  if (!ctx.halaqa?.teacher) return { skipped: 'لا يوجد معلم للحلقة' };
  if (dryRun) return { students: students.length };
  const { createFor } = require('../controllers/listeningController');
  const c = rule.config;
  const fields = { reciter: c.reciter, reciterName: c.reciterName, style: 'murattal', surah: c.surah, fromAyah: c.fromAyah, toAyah: c.toAyah, repeats: c.repeats, dueAt: new Date(Date.now() + c.dueInDays * 86400000) };
  const rows = await createFor({ students: students.map((s) => ({ ...s, halaqa: s.halaqa })), fields, assignedBy: ctx.halaqa.teacher, key: `auto:${run._id}` });
  return { assignments: rows.length };
}

async function halaqasFor(conditions) {
  const filter = { active: true, ...(conditions.halaqas?.length ? { _id: { $in: conditions.halaqas } } : {}) };
  return Halaqa.find(filter).select('name').lean();
}

async function periodReportAction({ rule, ctx, run, dryRun }) {
  const halaqas = await halaqasFor(rule.conditions);
  const students = await Student.find({ halaqa: { $in: halaqas.map((h) => h._id) }, active: true }).select('halaqa').lean();
  if (dryRun) return { students: students.length, period: ctx.period };
  const { generate } = require('../controllers/periodReportController');
  const actor = await User.findById(rule.createdBy).select('name').lean();
  let count = 0;
  for (let i = 0; i < students.length; i += 300) {
    count += (await generate({ students: students.slice(i, i + 300), from: ctx.period.from, to: ctx.period.to, user: actor, source: 'automation', publish: rule.config.publish })).length;
  }
  return { reports: count, published: rule.config.publish, run: String(run._id) };
}

async function awardAction({ rule, event, ctx, dryRun }) {
  const { helpers } = require('../controllers/awardController');
  const actor = (await User.findById(rule.createdBy).select('name').lean()) || { _id: rule.createdBy };
  const publish = rule.action === 'award.generate' && rule.config.autoPublish === true;
  const out = [];
  if (event === 'initiative.ended') {
    const { Initiative } = require('../models/initiativeModel');
    const initiative = await Initiative.findById(ctx.initiative);
    if (!initiative) return { skipped: 'المبادرة غير موجودة' };
    const { rankingFor } = require('../controllers/initiativeController');
    const { ranked } = await rankingFor(initiative, 'all');
    const top = ranked[0];
    if (!top) return { skipped: 'لا يوجد مشاركون معتمدون' };
    if (ranked[1]?.rank === top.rank) return { skipped: 'تعادل في المركز الأول — يُختار الفائز يدويًا' };
    if (dryRun) return { candidates: 1 };
    out.push(await helpers.systemAward({
      type: 'initiative', title: `الأول في مبادرة ${initiative.name}`.slice(0, 80), from: initiative.startDay, to: initiative.endDay,
      studentId: top.student, snapshot: { points: top.points, approvedDays: top.approvedDays, rank: 1 }, reason: `المركز الأول بـ ${top.points} نقطة`,
      actor, publish, uniqueKey: `initiative:${initiative._id}`,
    }));
    return { awards: out };
  }
  const type = rule.config.awardType;
  const { from, to } = ctx.period;
  const targets = type === 'month_knight' ? [null] : await halaqasFor(rule.conditions);
  for (const h of targets) {
    const result = await helpers.nominate({ type, from, to, halaqa: h ? String(h._id) : null });
    const top = result.candidates[0];
    if (!top) { out.push({ halaqa: h?.name, skipped: 'لا يوجد مرشح مؤهل' }); continue; }
    if (result.topTie) { out.push({ halaqa: h?.name, skipped: 'تعادل — يُختار يدويًا' }); continue; }
    if (dryRun) { out.push({ halaqa: h?.name, candidate: true }); continue; }
    out.push(await helpers.systemAward({
      type, title: TITLES[type], halaqa: h ? h._id : null, from, to, studentId: top.student.id,
      snapshot: { score: top.score ?? null, rank: top.rank ?? 1, metrics: top.metrics, reasons: top.reasons }, reason: 'ترشيح تلقائي من قاعدة أتمتة', actor, publish,
    }));
  }
  return { awards: out };
}

async function runAction({ rule, event, payload, run, dryRun = false }) {
  const ctx = await contextOf(event, payload);
  if (!ctx) return { skipped: 'بيانات الحدث غير متاحة' };
  if (!matches(rule.conditions || {}, ctx)) return { skipped: 'الشروط غير متحققة' };
  switch (rule.action) {
    case 'notification.send': return notifyAction({ rule, ctx, run, dryRun });
    case 'supervision_task.create': return notifyAction({ rule, ctx, run, dryRun, task: true });
    case 'listening.create': return listeningAction({ rule, ctx, run, dryRun });
    case 'period_report.generate': return periodReportAction({ rule, ctx, run, dryRun });
    case 'award.nominate':
    case 'award.generate': return awardAction({ rule, event, ctx, run, dryRun });
    default: throw new Error('إجراء غير مدعوم');
  }
}

module.exports = { runAction, contextOf, matches };
