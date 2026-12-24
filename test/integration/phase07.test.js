// Phase 07: مراجعة التقارير والتصحيح، الدرجات، التقارير الدورية، محرك الأتمتة، الإنجازات، التحليلات والصلاحيات — بيانات وهمية.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../support/testServer');
const Halaqa = require('../../models/halaqaModel');
const Student = require('../../models/studentModel');
const User = require('../../models/userModel');
const Notification = require('../../models/notificationModel');
const AuditLog = require('../../models/auditLogModel');
const Award = require('../../models/awardModel');
const PeriodReport = require('../../models/periodReportModel');
const FollowUp = require('../../models/studentFollowUpModel');
const { AutomationRule, AutomationRun, ListeningAssignment } = require('../../models/educationalExpansionModel');
const engine = require('../../utils/automationEngine');
const { today } = require('../../utils/dates');

before(h.start); after(h.stop);
const c = {};
const api = (m, p, t, b) => h.api(m, p, { token: t, body: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  await h.start();
  process.env.AUTOMATION_DISABLED = '1'; // الأحداث تُشغّل صراحة عبر engine.handle في الاختبار (حتمية)
  const mk = async (k, phone, role) => { c[k] = await h.createUser({ name: `مستخدم ${k}`, phone, role }); c[`${k}T`] = (await h.login(phone)).token; };
  await mk('admin', '01000000801', 'admin');
  await mk('supA', '01100000801', 'supervisor');
  await mk('supB', '01100000802', 'supervisor');
  await mk('tA', '01100000803', 'teacher');
  await mk('tB', '01100000804', 'teacher');
  await mk('pA', '01200000801', 'parent');
  await mk('pB', '01200000802', 'parent');
  await mk('stu', '01200000803', 'student');
  c.hA = await Halaqa.create({ name: 'حلقة النور', teacher: c.tA._id, supervisor: c.supA._id, days: [0, 1, 2, 3, 4, 5, 6] });
  c.hB = await Halaqa.create({ name: 'حلقة الهدى', teacher: c.tB._id, supervisor: c.supB._id, days: [0, 1, 2, 3, 4, 5, 6] });
  c.sA = await Student.create({ fullName: 'أحمد علي', age: 10, gender: 'male', parent: c.pA._id, halaqa: c.hA._id, userAccount: c.stu._id });
  c.sA2 = await Student.create({ fullName: 'عمر علي', age: 9, gender: 'male', parent: c.pA._id, halaqa: c.hA._id });
  c.sB = await Student.create({ fullName: 'خالد حسن', age: 11, gender: 'male', parent: c.pB._id, halaqa: c.hB._id });
  // جلسة اليوم لحلقة النور: حاضر بحفظ + غائب
  const opened = await api('POST', '/sessions', c.tAT, { halaqa: String(c.hA._id) });
  c.session = opened.json.data._id;
  await api('PUT', `/sessions/${c.session}/students/${c.sA._id}`, c.tAT, { attendance: 'present', memorization: { surah: 108, fromAyah: 1, toAyah: 3, grade: 'excellent' }, parentNote: 'أداء رائع' });
  await api('PUT', `/sessions/${c.session}/students/${c.sA2._id}`, c.tAT, { attendance: 'absent' });
  assert.equal((await api('PATCH', `/sessions/${c.session}`, c.tAT, { status: 'completed' })).status, 200);
});

test('A2: session scores are computed on the server and settings are versioned and audited', async () => {
  const initial = await api('GET', '/reports/scoring', c.adminT);
  assert.equal(initial.json.data.current.version, 0); assert.equal(initial.json.data.current.provisional, false, 'approved baseline');
  assert.deepEqual(initial.json.data.current.weights, { attendance: 20, memorization: 30, revision: 25, overall: 15, homework: 10 });
  assert.equal(initial.json.data.visibleToFamily, false, 'hidden from families by default');
  const s = await api('GET', `/sessions/${c.session}`, c.tAT);
  const row = (id) => s.json.data.students.find((x) => String(x.student._id) === String(id));
  assert.equal(row(c.sA._id).score.score, 100);
  assert.equal(row(c.sA2._id).score.score, 0);
  assert.equal(s.json.data.scoring.version, 0);
  // لا يمكن حقن درجة من العميل
  await api('PUT', `/sessions/${c.session}/students/${c.sA._id}`, c.tAT, { attendance: 'present', score: 5 });
  assert.equal((await FollowUp.findOne({ student: c.sA._id }).lean()).score, undefined);
  assert.equal((await api('PUT', '/reports/scoring', c.tAT, { weights: { attendance: 50 } })).status, 403);
  assert.equal((await api('PUT', '/reports/scoring', c.adminT, { weights: { attendance: 500 } })).status, 400);
  const saved = await api('PUT', '/reports/scoring', c.adminT, { weights: { attendance: 50 }, deductions: { late: 10 } });
  assert.equal(saved.status, 200); assert.equal(saved.json.data.current.version, 1); assert.equal(saved.json.data.visibleToFamily, false);
  assert.ok(await AuditLog.exists({ action: 'report.scoring' }));
  // الجلسة السابقة تبقى على الإصدار الساري وقتها
  assert.equal((await api('GET', `/sessions/${c.session}`, c.tAT)).json.data.scoring.version, 0);
  assert.equal((await api('GET', '/reports/scoring', c.supAT)).status, 200);
  assert.equal((await api('GET', '/reports/scoring', c.pAT)).status, 403);
});

test('A1: supervisor review, correction request, teacher response, history and notifications stay with staff', async () => {
  assert.equal((await api('POST', `/reports/${c.session}/review-notes`, c.supBT, { text: 'خارج النطاق', requestCorrection: true })).status, 404);
  const req = await api('POST', `/reports/${c.session}/review-notes`, c.supAT, { text: 'سجّل المراجعة القريبة للطالب', requestCorrection: true });
  assert.equal(req.status, 201); assert.equal(req.json.data.correctionStatus, 'requested');
  const n = await Notification.findOne({ user: c.tA._id, type: 'report_review' }).lean();
  assert.ok(n); assert.equal(n.link, `/dashboard/sessions/${c.session}`);
  const queue = await api('GET', '/sessions?correction=requested', c.supAT);
  assert.ok(queue.json.data.some((x) => String(x._id) === String(c.session)));
  assert.equal((await api('GET', '/sessions?correction=requested', c.supBT)).json.data.length, 0);
  // التعديل بعد الإنهاء يحفظ لقطة سابقة
  await api('PUT', `/sessions/${c.session}/students/${c.sA._id}`, c.tAT, { attendance: 'present', memorization: { surah: 108, fromAyah: 1, toAyah: 3, grade: 'excellent' }, review: { surah: 112, fromAyah: 1, toAyah: 4, grade: 'good' } });
  const rec = await FollowUp.findOne({ student: c.sA._id }).lean();
  assert.ok(rec.revisions.length >= 1); assert.equal(rec.revisions.at(-1).byName, 'مستخدم tA');
  // ولي الأمر لا يرى ملاحظات المراجعة ولا السجل الداخلي
  const family = await api('GET', `/parent/children/${c.sA._id}/report`, c.pAT);
  assert.ok(!JSON.stringify(family.json).includes('سجّل المراجعة القريبة')); assert.ok(!JSON.stringify(family.json).includes('revisions'));
  assert.equal((await api('POST', `/reports/${c.session}/resolve-correction`, c.tBT, { response: 'x' })).status, 404);
  const done = await api('POST', `/reports/${c.session}/resolve-correction`, c.tAT, { response: 'أضفت المراجعة' });
  assert.equal(done.status, 200); assert.equal(done.json.data.correctionStatus, 'resolved');
  assert.equal(done.json.data.reviewNotes.at(-1).kind, 'correction_response');
  // إشعار «تقرير مستني مراجعتك» عند الإنهاء له مفتاح مستقل (room_report_review) ولا يُحسب ضمن رد التصحيح
  assert.equal(await Notification.countDocuments({ user: c.supA._id, type: 'report_review', key: /^report:corrected:/ }), 1);
  assert.equal(await Notification.countDocuments({ user: c.supA._id, type: 'report_review', key: /^room_report_review:/ }), 1);
  const detail = await api('GET', `/sessions/${c.session}`, c.supAT);
  assert.equal(detail.json.data.review.correctionStatus, 'resolved'); assert.equal(detail.json.data.review.notes.length, 2);
});

test('A3/A4: periodic reports are scoped, published to the family only and hide scores unless enabled', async () => {
  const day = today();
  assert.equal((await api('POST', '/period-reports/generate', c.tBT, { halaqa: String(c.hA._id), from: day, to: day })).status, 403);
  assert.equal((await api('POST', '/period-reports/generate', c.pAT, { halaqa: String(c.hA._id), from: day, to: day })).status, 403);
  const gen = await api('POST', '/period-reports/generate', c.tAT, { halaqa: String(c.hA._id), from: day, to: day });
  assert.equal(gen.status, 201); assert.equal(gen.json.data.count, 2);
  // إعادة التوليد لنفس الفترة لا تكرر التقارير
  await api('POST', '/period-reports/generate', c.tAT, { halaqa: String(c.hA._id), from: day, to: day });
  assert.equal(await PeriodReport.countDocuments({ from: day, to: day }), 2);
  assert.equal((await api('GET', '/period-reports', c.pAT)).json.data.length, 0, 'drafts are not visible to parents');
  const mine = (await api('GET', `/period-reports?student=${c.sA._id}`, c.tAT)).json.data[0];
  assert.equal(mine.metrics.sessions, 1); assert.equal(mine.metrics.attendance.rate, 100); assert.ok(mine.metrics.score.average > 0);
  assert.equal(mine.previous, null, 'no fabricated comparison without previous data');
  const absent = (await api('GET', `/period-reports?student=${c.sA2._id}`, c.tAT)).json.data[0];
  assert.equal(absent.metrics.attendance.rate, 0); assert.equal(absent.metrics.memorization.ayahs, 0);
  const pub = await api('PATCH', `/period-reports/${mine._id}`, c.tAT, { publish: true, teacherComment: 'استمر' });
  assert.equal(pub.json.data.status, 'published');
  const parent = await api('GET', '/period-reports', c.pAT);
  assert.equal(parent.json.data.length, 1); assert.equal(parent.json.data[0].metrics.score, undefined);
  assert.ok(await Notification.exists({ user: c.pA._id, type: 'period_report' }));
  assert.equal((await api('GET', `/period-reports/${mine._id}`, c.pBT)).status, 404);
  assert.equal((await api('GET', '/period-reports', c.stuT)).json.data.length, 1);
  await api('PUT', '/reports/scoring', c.adminT, { visibleToFamily: true });
  assert.ok((await api('GET', '/period-reports', c.pAT)).json.data[0].metrics.score.average > 0);
});

test('B: legacy and unvalidated rules never run; activated rules run once per event', async () => {
  assert.equal((await api('POST', '/education-v2/automation/rules', c.tAT, { name: 'x', event: 'session.completed', action: 'notification.send' })).status, 403);
  assert.equal((await api('POST', '/education-v2/automation/rules', c.adminT, { name: 'قديمة', event: 'student_report.approved', action: 'notification.send', config: { recipients: ['teacher'], title: 't' } })).status, 400);
  assert.equal((await api('POST', '/education-v2/automation/rules', c.adminT, { name: 'ممنوع', event: 'session.completed', action: 'award.generate', config: {} })).status, 400);
  assert.equal((await api('POST', '/education-v2/automation/rules', c.adminT, { name: 'مستلم خاطئ', event: 'session.completed', action: 'notification.send', config: { recipients: ['trainee'], title: 't' } })).status, 400);
  // قاعدة قديمة مفعلة بلا activatedAt (قبل الترقية) لا تُنفذ
  await AutomationRule.create({ name: 'قديمة مفعلة', enabled: true, event: 'session.completed', action: 'notification.send', config: { recipients: ['teacher'], title: 'قديم' }, createdBy: c.admin._id });
  assert.equal((await engine.handle('session.completed', { session: c.session, halaqa: c.hA._id })).length, 0);
  const listed = (await api('GET', '/education-v2/automation/rules', c.adminT)).json.data.find((r) => r.name === 'قديمة مفعلة');
  assert.equal(listed.needsActivation, true); assert.equal(listed.active, false);

  const rule = await api('POST', '/education-v2/automation/rules', c.adminT, { name: 'إشعار اكتمال', event: 'session.completed', action: 'notification.send', conditions: { attendance: ['absent'] }, config: { recipients: ['teacher', 'parents'], title: 'غياب في {halaqa}', body: 'غاب {student}' } });
  assert.equal(rule.status, 201); assert.equal(rule.json.data.enabled, false); assert.match(rule.json.data.summary, /اكتمال جلسة/);
  // محاكاة بلا إرسال
  const before = await Notification.countDocuments({ type: 'automation' });
  const sim = await api('POST', `/education-v2/automation/rules/${rule.json.data._id}/simulate`, c.adminT);
  assert.equal(sim.json.data.available, true); assert.equal(sim.json.data.result.recipients, 2);
  assert.equal(await Notification.countDocuments({ type: 'automation' }), before);
  const on = await api('PATCH', `/education-v2/automation/rules/${rule.json.data._id}`, c.adminT, { enabled: true });
  assert.equal(on.json.data.active, true); assert.ok(on.json.data.activatedAt);
  assert.ok(await AuditLog.exists({ action: 'automation.rule_activate' }));
  // الحدث المكرر والمتزامن لا يكرر التنفيذ
  await Promise.all([1, 2, 3].map(() => engine.handle('session.completed', { session: c.session, halaqa: c.hA._id })));
  await engine.handle('session.completed', { session: c.session, halaqa: c.hA._id });
  const runs = await AutomationRun.find({ rule: rule.json.data._id }).lean();
  assert.equal(runs.length, 1); assert.equal(runs[0].status, 'succeeded');
  // ولي الأمر يُشعر عن ابنه الغائب فقط، والمعلم مرة واحدة
  const parentNotes = await Notification.find({ user: c.pA._id, type: 'automation' }).lean();
  assert.equal(parentNotes.length, 1); assert.match(parentNotes[0].title + parentNotes[0].body, /عمر علي/);
  assert.ok(!JSON.stringify(parentNotes).includes('أحمد علي'));
  assert.equal(await Notification.countDocuments({ user: c.tA._id, type: 'automation' }), 1);
  assert.equal(await Notification.countDocuments({ user: c.pB._id, type: 'automation' }), 0);
  const history = await api('GET', `/education-v2/automation/runs?rule=${rule.json.data._id}`, c.adminT);
  assert.equal(history.json.pagination.total, 1);
});

test('B: conditions, listening action, failures with bounded retries and admin alert', async () => {
  const other = await api('POST', '/education-v2/automation/rules', c.adminT, { name: 'حلقة أخرى فقط', event: 'session.completed', action: 'notification.send', conditions: { halaqas: [String(c.hB._id)] }, config: { recipients: ['teacher'], title: 'ت' } });
  await api('PATCH', `/education-v2/automation/rules/${other.json.data._id}`, c.adminT, { enabled: true });
  const listen = await api('POST', '/education-v2/automation/rules', c.adminT, { name: 'استماع بعد الجلسة', event: 'session.completed', action: 'listening.create', config: { reciter: 'ar.alafasy', surah: 112, fromAyah: 1, toAyah: 4, repeats: 2, dueInDays: 3 } });
  await api('PATCH', `/education-v2/automation/rules/${listen.json.data._id}`, c.adminT, { enabled: true });
  await engine.handle('session.completed', { session: c.session, halaqa: c.hA._id, seq: 'second-check' });
  const skipped = await AutomationRun.findOne({ rule: other.json.data._id }).lean();
  assert.equal(skipped.result.skipped, 'الشروط غير متحققة');
  const asg = await ListeningAssignment.find({ surah: 112 }).lean();
  assert.equal(asg.length, 1, 'only present students get the assignment');
  assert.equal(String(asg[0].student), String(c.sA._id)); assert.equal(String(asg[0].assignedBy), String(c.tA._id));
  // قاعدة تفشل (إعدادات تالفة في القاعدة): 3 محاولات بحد أقصى ثم تنبيه الإدارة مرة واحدة
  const bad = await AutomationRule.create({ name: 'تالفة', enabled: true, activatedAt: new Date(), event: 'report.corrected', action: 'notification.send', config: { recipients: ['nobody'], title: 't' }, createdBy: c.admin._id });
  await engine.handle('report.corrected', { session: c.session, halaqa: c.hA._id, seq: 99 });
  let run = await AutomationRun.findOne({ rule: bad._id }).lean();
  assert.equal(run.status, 'failed'); assert.equal(run.attempts, 1); assert.ok(run.nextAttemptAt);
  await engine.execute(run._id); await engine.execute(run._id);
  assert.equal(await engine.execute(run._id), null, 'no more than three attempts');
  run = await AutomationRun.findOne({ rule: bad._id }).lean();
  assert.equal(run.attempts, 3);
  assert.equal(await Notification.countDocuments({ user: c.admin._id, type: 'automation', key: { $regex: `^automation:failed:${run._id}` } }), 1);
  // إعادة يدوية بعد الإصلاح
  await AutomationRule.updateOne({ _id: bad._id }, { $set: { config: { recipients: ['teacher'], title: 'تم' } } });
  const retry = await api('POST', `/education-v2/automation/runs/${run._id}/retry`, c.adminT);
  assert.equal(retry.json.data.status, 'succeeded');
});

test('B/C: award automation nominates once and never duplicates', async () => {
  await api('PUT', '/awards/criteria', c.adminT, { weights: { attendance: 40, memorization: 30, review: 15, grades: 15, homework: 0 }, minSessions: 1 });
  const mk = async (name) => {
    const r = await api('POST', '/education-v2/automation/rules', c.adminT, { name, event: 'schedule.weekly', action: 'award.nominate', conditions: { halaqas: [String(c.hA._id)] }, config: { awardType: 'halaqa_knight' } });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    await api('PATCH', `/education-v2/automation/rules/${r.json.data._id}`, c.adminT, { enabled: true });
    return r.json.data._id;
  };
  await mk('فارس الأسبوع 1'); await mk('فارس الأسبوع 2');
  const day = today();
  await engine.handle('schedule.weekly', { period: { from: day, to: day } });
  await engine.handle('schedule.weekly', { period: { from: day, to: day } });
  const awards = await Award.find({ type: 'halaqa_knight' }).lean();
  assert.equal(awards.length, 1, 'one draft award despite two rules and a repeated event');
  assert.equal(awards[0].status, 'draft'); assert.equal(String(awards[0].student), String(c.sA._id));
});

test('B: queued runs of inactive or legacy rules close quietly without action, stats or alerts', async () => {
  const legacy = await AutomationRule.create({ name: 'قديمة بسجل معلق', enabled: true, event: 'session.completed', action: 'notification.send', config: { recipients: ['teacher'], title: 'x' }, createdBy: c.admin._id });
  const run = await AutomationRun.create({ rule: legacy._id, eventId: 'legacy:queued', event: 'session.completed', payload: { session: c.session, halaqa: c.hA._id }, status: 'failed', attempts: 1, nextAttemptAt: new Date(Date.now() - 1000) });
  const alerts = await Notification.countDocuments({ type: 'automation', user: c.admin._id });
  await engine.retryDue();
  const after = await AutomationRun.findById(run._id).lean();
  assert.equal(after.status, 'failed'); assert.equal(after.attempts, engine.MAX_ATTEMPTS); assert.equal(after.nextAttemptAt, undefined);
  assert.match(after.error, /غير مفعّلة/);
  const rule = await AutomationRule.findById(legacy._id).lean();
  assert.equal(rule.runCount || 0, 0); assert.equal(rule.lastStatus, undefined);
  assert.equal(await Notification.countDocuments({ type: 'automation', user: c.admin._id }), alerts);
  await engine.retryDue();
  assert.equal((await AutomationRun.findById(run._id).lean()).attempts, engine.MAX_ATTEMPTS, 'not picked again');
});

test('B: chained events are bounded to one step (loop prevention)', async () => {
  delete process.env.AUTOMATION_DISABLED;
  try {
    assert.equal(engine.emit('award.published', { award: '0'.repeat(24) }), true, 'a direct event is accepted');
    assert.equal(engine.chain.run({ depth: 0 }, () => engine.emit('award.published', { award: '1'.repeat(24) })), true, 'one step from an automation action is allowed');
    assert.equal(engine.chain.run({ depth: 1 }, () => engine.emit('session.completed', { session: c.session, halaqa: c.hA._id, seq: 'loop' })), false, 'deeper chains are dropped');
  } finally { process.env.AUTOMATION_DISABLED = '1'; }
  await wait(50);
  assert.equal(await AutomationRun.countDocuments({ eventId: { $regex: ':loop$' } }), 0);
});

test('C: achievements are scoped to the family and staff scope', async () => {
  assert.equal((await api('GET', `/achievements/${c.sA._id}`, c.pBT)).status, 404);
  assert.equal((await api('GET', `/achievements/${c.sA._id}`, c.tBT)).status, 404);
  const mine = await api('GET', `/achievements/${c.sA._id}`, c.pAT);
  assert.equal(mine.status, 200); assert.equal(mine.json.data.stats.listeningCompleted, 0);
  assert.equal((await api('GET', `/achievements/${c.sA._id}`, c.stuT)).status, 200);
  const me = await api('GET', '/achievements/me', c.stuT);
  assert.equal(me.status, 200); assert.equal(String(me.json.data.student.id), String(c.sA._id));
  assert.equal((await api('GET', '/achievements/me', c.pAT)).status, 400);
});

test('D/E: analytics are role-scoped; finance needs its permission; granular permissions are enforced', async () => {
  const own = await api('GET', '/analytics/overview', c.tAT);
  assert.equal(own.status, 200); assert.equal(own.json.data.scope, 'own');
  assert.deepEqual(own.json.data.byHalaqa.map((x) => x.name), ['حلقة النور']);
  assert.equal(own.json.data.finance, null);
  assert.equal(own.json.data.current.attendance.rate, 50);
  const b = await api('GET', '/analytics/overview', c.tBT);
  assert.deepEqual(b.json.data.byHalaqa.map((x) => x.name), ['حلقة الهدى']);
  assert.equal((await api('GET', `/analytics/overview?halaqa=${c.hA._id}`, c.tBT)).status, 403);
  assert.equal((await api('GET', '/analytics/overview', c.pAT)).status, 403);
  const center = await api('GET', '/analytics/overview', c.adminT);
  assert.equal(center.json.data.scope, 'center'); assert.ok(center.json.data.finance); assert.equal(center.json.data.byHalaqa.length, 2);
  // صلاحيات دقيقة: تُمنح صراحة ولا توسّع غيرها
  assert.equal((await api('GET', '/education-v2/automation/rules', c.tBT)).status, 403);
  await User.updateOne({ _id: c.tB._id }, { permissions: ['automation', 'analytics'] });
  const tB = (await h.login('01100000804')).token;
  assert.equal((await api('GET', '/education-v2/automation/rules', tB)).status, 200);
  const wide = await api('GET', '/analytics/overview?from=2026-01-01&to=2026-12-31', tB);
  assert.equal(wide.json.data.scope, 'center'); assert.equal(wide.json.data.finance, null, 'analytics permission does not grant finance');
  assert.equal((await api('GET', '/finance/overview', tB)).status, 403);
  await wait(10);
});
