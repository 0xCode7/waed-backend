// Phase 06.3: سجل التقييمات، الزيارات الإشرافية وخطط التحسين، مشاركة الموظفين في البرامج،
// قوالب التكريم للبنين/البنات، وأول الحاضرين من الوصول الموثّق — بيانات وهمية على قاعدة اختبار معزولة.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../support/testServer');
const Halaqa = require('../../models/halaqaModel');
const Student = require('../../models/studentModel');
const User = require('../../models/userModel');
const Program = require('../../models/programModel');
const ProgramType = require('../../models/programTypeModel');
const AuditLog = require('../../models/auditLogModel');
const FollowUp = require('../../models/studentFollowUpModel');
const { FormResponse } = require('../../models/educationalExpansionModel');
const { today } = require('../../utils/dates');
const { scoreAnswers } = require('../../utils/formScoring');
const { rankFirstAttendees } = require('../../utils/firstAttendee');

before(h.start); after(h.stop);
const c = {};
const api = (method, path, token, body) => h.api(method, path, { token, body });

before(async () => {
  await h.start();
  const mk = async (key, name, phone, role) => { c[key] = await h.createUser({ name, phone, role }); c[`${key}T`] = (await h.login(phone)).token; };
  await mk('admin', 'إدارة الإكمال', '01000000631', 'admin');
  await mk('sup', 'مشرف الإكمال', '01100000631', 'supervisor');
  await mk('sup2', 'مشرف آخر', '01100000632', 'supervisor');
  await mk('t1', 'معلم أول', '01100000633', 'teacher');
  await mk('t2', 'معلم ثان', '01100000634', 'teacher');
  await mk('affairs', 'شؤون الطلاب', '01100000635', 'teacher');
  await User.updateOne({ _id: c.affairs._id }, { permissions: ['student_affairs'] });
  c.affairsT = (await h.login('01100000635')).token;
  await mk('parent', 'ولي أمر الإكمال', '01200000631', 'parent');
  c.h1 = await Halaqa.create({ name: 'حلقة الإكمال', teacher: c.t1._id, supervisor: c.sup._id, days: [0, 1, 2, 3, 4, 5, 6] });
  c.h2 = await Halaqa.create({ name: 'حلقة أخرى', teacher: c.t2._id, supervisor: c.sup2._id });
  c.boy = await Student.create({ fullName: 'طالب أول', age: 10, gender: 'male', parent: c.parent._id, halaqa: c.h1._id });
  c.girl = await Student.create({ fullName: 'طالبة ثانية', age: 10, gender: 'female', parent: c.parent._id, halaqa: c.h1._id });
  const form = async (purpose, fields) => {
    const made = await api('POST', '/education-v2/forms', c.adminT, { name: `نموذج ${purpose}`, purpose, audience: ['teacher'], sections: [{ title: 'قسم', fields }] });
    assert.equal(made.status, 201);
    await api('PATCH', `/education-v2/forms/${made.json.data._id}`, c.adminT, { status: 'published' });
    return made.json.data._id;
  };
  c.selfForm = await form('post_session', [{ key: 'ready', label: 'الاستعداد', type: 'rating', weight: 1, min: 1, max: 5, required: true }, { key: 'note', label: 'ملاحظة', type: 'text' }]);
  c.supForm = await form('supervision', [{ key: 'tajweed', label: 'التجويد', type: 'boolean', weight: 2 }]);
});

test('form scoring uses weighted answered fields only', () => {
  const sections = [{ fields: [{ key: 'a', type: 'rating', weight: 1, min: 1, max: 5 }, { key: 'b', type: 'boolean', weight: 1 }, { key: 'c', type: 'text', weight: 5 }, { key: 'd', type: 'rating', weight: 3 }] }];
  assert.equal(scoreAnswers(sections, [{ key: 'a', value: 5 }, { key: 'b', value: false }, { key: 'c', value: 'x' }, { key: 'd', na: true }]), 50);
  assert.equal(scoreAnswers(sections, []), null);
});

test('evaluation history is scoped by role and keeps the answered version', async () => {
  const sent = await api('POST', `/education-v2/forms/${c.selfForm}/responses`, c.t1T, { answers: [{ key: 'ready', value: 4 }], subject: { kind: 'halaqa', id: String(c.h1._id) } });
  assert.equal(sent.status, 201); assert.equal(sent.json.data.score, 75);
  assert.equal((await api('POST', `/education-v2/forms/${c.selfForm}/responses`, c.t1T, { answers: [{ key: 'ready', value: 3 }], subject: { kind: 'bad', id: 'x' } })).status, 400);
  const mine = await api('GET', '/education-v2/responses?purpose=post_session', c.t1T);
  assert.equal(mine.status, 200); assert.equal(mine.json.data.length, 1); assert.equal(mine.json.data[0].subject.name, 'حلقة الإكمال');
  assert.equal(mine.json.data[0].answers, undefined);
  assert.equal((await api('GET', '/education-v2/responses', c.t2T)).json.data.length, 0);
  assert.equal((await api('GET', `/education-v2/responses/${sent.json.data._id}`, c.t2T)).status, 404);
  assert.equal((await api('GET', '/education-v2/responses', c.supT)).json.data.length, 1);
  assert.equal((await api('GET', '/education-v2/responses', c.sup2T)).json.data.length, 0);
  assert.equal((await api('GET', '/education-v2/responses', c.parentT)).status, 403);
  const detail = await api('GET', `/education-v2/responses/${sent.json.data._id}`, c.adminT);
  assert.equal(detail.status, 200); assert.equal(detail.json.data.sections[0].fields.length, 2); assert.equal(detail.json.data.answers[0].value, 4);
});

test('supervision visits: scope, linked evaluation, teacher view and improvement updates', async () => {
  const resp = await api('POST', `/education-v2/forms/${c.supForm}/responses`, c.supT, { answers: [{ key: 'tajweed', value: true }], subject: { kind: 'user', id: String(c.t1._id) } });
  assert.equal(resp.status, 201);
  assert.equal((await api('POST', '/education-v2/supervision', c.sup2T, { halaqa: String(c.h1._id), mode: 'field' })).status, 403);
  assert.equal((await api('POST', '/education-v2/supervision', c.supT, { halaqa: String(c.h1._id), teacher: String(c.t2._id), mode: 'field' })).status, 400);
  // تقييم من المشرف نفسه لكنه ليس إشرافيًا (نموذج عام للمشرفين) — لا يُربط بزيارة
  const general = await api('POST', '/education-v2/forms', c.adminT, { name: 'استبيان المشرفين', purpose: 'general', audience: ['supervisor'], sections: [{ title: 'قسم', fields: [{ key: 'q', label: 'سؤال', type: 'boolean' }] }] });
  await api('PATCH', `/education-v2/forms/${general.json.data._id}`, c.adminT, { status: 'published' });
  const own = await api('POST', `/education-v2/forms/${general.json.data._id}/responses`, c.supT, { answers: [{ key: 'q', value: true }] });
  assert.equal(own.status, 201);
  assert.equal((await api('POST', '/education-v2/supervision', c.supT, { halaqa: String(c.h1._id), mode: 'field', formResponse: own.json.data._id })).status, 400);
  const made = await api('POST', '/education-v2/supervision', c.supT, {
    halaqa: String(c.h1._id), mode: 'field', formResponse: resp.json.data._id, observations: 'ملاحظة', internalNotes: 'سري', supervisor: String(c.sup2._id),
    improvement: [{ action: 'تحسين التصحيح', dueAt: '2027-01-15' }],
  });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  const visit = made.json.data;
  assert.equal(String(visit.supervisor._id), String(c.sup._id)); assert.equal(visit.teacher.name, 'معلم أول'); assert.equal(visit.halaqa.name, 'حلقة الإكمال');
  assert.equal(String((await FormResponse.findById(resp.json.data._id)).visit), String(visit._id));
  // لا يُعاد ربط نفس التقييم بزيارة أخرى
  assert.equal((await api('POST', '/education-v2/supervision', c.supT, { halaqa: String(c.h1._id), mode: 'online', formResponse: resp.json.data._id })).status, 400);

  const teacherList = await api('GET', '/education-v2/supervision', c.t1T);
  assert.equal(teacherList.status, 200); assert.equal(teacherList.json.data.length, 1); assert.equal(teacherList.json.data[0].internalNotes, undefined);
  assert.equal(teacherList.json.data[0].formResponse, undefined); assert.equal(teacherList.json.data[0].hasEvaluation, true);
  assert.equal((await api('GET', `/education-v2/supervision/${visit._id}`, c.t1T)).json.data.internalNotes, undefined);
  assert.equal((await api('GET', `/education-v2/supervision/${visit._id}`, c.supT)).json.data.internalNotes, 'سري');
  assert.equal((await api('GET', `/education-v2/supervision/${visit._id}`, c.t2T)).status, 404);
  assert.equal((await api('GET', `/education-v2/supervision/${visit._id}`, c.sup2T)).status, 404);
  assert.equal((await api('GET', '/education-v2/supervision', c.parentT)).status, 403);

  const actionId = visit.improvement[0]._id;
  const path = `/education-v2/supervision/${visit._id}/improvement/${actionId}`;
  assert.equal((await api('PATCH', path, c.t1T, { action: 'تغيير' })).status, 403);
  assert.equal((await api('PATCH', path, c.t2T, { status: 'done' })).status, 404);
  const done = await api('PATCH', path, c.t1T, { status: 'done' });
  assert.equal(done.status, 200); assert.equal(done.json.data.improvement[0].status, 'done'); assert.ok(done.json.data.improvement[0].completedAt);
  const edited = await api('PATCH', path, c.supT, { status: 'open', action: 'تحسين التصحيح الفوري' });
  assert.equal(edited.json.data.improvement[0].status, 'open'); assert.equal(edited.json.data.improvement[0].completedAt, undefined);
  assert.ok(await AuditLog.exists({ action: 'supervision.improvement' }));
});

test('staff training enrolment keeps student enrolment separate and is admin-managed', async () => {
  const type = await ProgramType.create({ name: 'تدريب الإكمال', active: true });
  const training = await api('POST', '/programs', c.adminT, { name: 'تأهيل المعلمين', type: type._id, audiences: ['teacher'] });
  const kids = await api('POST', '/programs', c.adminT, { name: 'برنامج الطلاب', type: type._id, audiences: ['student'] });
  assert.equal((await api('POST', `/programs/${kids.json.data._id}/participants`, c.adminT, { users: [String(c.t1._id)] })).status, 400);
  assert.equal((await api('POST', `/programs/${training.json.data._id}/participants`, c.adminT, { users: [String(c.sup._id)] })).status, 400);
  assert.equal((await api('POST', `/programs/${training.json.data._id}/participants`, c.adminT, { users: [String(c.parent._id)] })).status, 400);
  assert.equal((await api('POST', `/programs/${training.json.data._id}/participants`, c.t1T, { users: [String(c.t1._id)] })).status, 403);
  const added = await api('POST', `/programs/${training.json.data._id}/participants`, c.adminT, { users: [String(c.t1._id), String(c.t2._id)] });
  assert.equal(added.status, 201); assert.equal(added.json.added, 2);
  assert.equal((await api('POST', `/programs/${training.json.data._id}/participants`, c.adminT, { users: [String(c.t1._id)] })).json.added, 0);
  const member = added.json.data.find((m) => String(m.user._id) === String(c.t1._id));
  assert.equal(member.status, 'enrolled');

  const bad = await api('PATCH', `/programs/${training.json.data._id}/participants/${member._id}`, c.adminT, { progress: 140 });
  assert.equal(bad.status, 400);
  const updated = await api('PATCH', `/programs/${training.json.data._id}/participants/${member._id}`, c.adminT, { status: 'completed', outcome: { rating: 4, notes: 'أداء جيد' } });
  assert.equal(updated.status, 200); assert.equal(updated.json.data.progress, 100); assert.ok(updated.json.data.completedAt); assert.equal(updated.json.data.outcome.rating, 4);
  assert.equal((await api('PATCH', `/programs/${training.json.data._id}/participants/${member._id}`, c.t1T, { progress: 10 })).status, 403);
  assert.ok(await AuditLog.exists({ action: 'program.participant' }));

  const mine = await api('GET', '/programs/my-training', c.t1T);
  assert.equal(mine.status, 200); assert.equal(mine.json.data.length, 1); assert.equal(mine.json.data[0].membership.status, 'completed');
  assert.equal((await api('GET', '/programs/my-training', c.parentT)).status, 403);
  assert.equal((await api('GET', '/programs/my-training', c.adminT)).status, 403);

  // إعادة إرسال قائمة المشاركين القديمة لا تمسح حالة التسجيل
  const program = await Program.findById(training.json.data._id).lean();
  const resend = await api('PATCH', `/programs/${training.json.data._id}`, c.adminT, { contextualMembers: program.contextualMembers.map((m) => ({ user: String(m.user), role: m.role, progress: m.progress })) });
  assert.equal(resend.status, 200);
  const after = (await Program.findById(training.json.data._id).lean()).contextualMembers.find((m) => String(m.user) === String(c.t1._id));
  assert.equal(after.status, 'completed'); assert.equal(after.outcome.rating, 4);
  // تسجيل الطلاب عبر Enrollment لم يتغير
  const enroll = await api('POST', `/programs/${kids.json.data._id}/enrollments`, c.adminT, { students: [String(c.boy._id)] });
  assert.ok([200, 201].includes(enroll.status), JSON.stringify(enroll.json));
});

test('award templates default per boys/girls and are audited', async () => {
  assert.equal((await api('PUT', '/awards/template-settings', c.t1T, {})).status, 403);
  assert.equal((await api('PUT', '/awards/template-settings', c.affairsT, { male: { id: 'modern', palette: 'night' }, female: { id: 'nope', palette: 'gold' } })).status, 400);
  const saved = await api('PUT', '/awards/template-settings', c.affairsT, { male: { id: 'modern', palette: 'night' }, female: { id: 'crescent', palette: 'gold' } });
  assert.equal(saved.status, 200);
  assert.deepEqual((await api('GET', '/awards/template-settings', c.adminT)).json.data.female, { id: 'crescent', palette: 'gold' });
  assert.ok(await AuditLog.exists({ action: 'award.templates' }));
  const day = today();
  const girl = await api('POST', '/awards', c.affairsT, { type: 'custom', title: 'تكريم خاص', from: day, to: day, studentId: String(c.girl._id), reason: 'تميز' });
  assert.equal(girl.status, 201, JSON.stringify(girl.json)); assert.equal(girl.json.data.template.id, 'crescent'); assert.equal(girl.json.data.template.palette, 'gold');
  const boy = await api('POST', '/awards', c.affairsT, { type: 'custom', title: 'تكريم خاص', from: day, to: day, studentId: String(c.boy._id), reason: 'تميز' });
  assert.equal(boy.json.data.template.id, 'modern');
  const explicit = await api('POST', '/awards', c.affairsT, { type: 'custom', title: 'تكريم ثالث', from: day, to: day, studentId: String(c.boy._id), reason: 'تميز', template: { id: 'minimal' } });
  assert.equal(explicit.json.data.template.id, 'minimal');
});

test('first attendee ranks verified server-side arrivals, not knight scoring', async () => {
  const day = today();
  const opened = await api('POST', '/sessions', c.t1T, { halaqa: String(c.h1._id) });
  assert.ok([200, 201].includes(opened.status), JSON.stringify(opened.json));
  const id = opened.json.data._id;
  assert.equal((await api('POST', `/sessions/${id}/arrivals`, c.t2T, { student: String(c.girl._id) })).status === 201, false);
  const first = await api('POST', `/sessions/${id}/arrivals`, c.t1T, { student: String(c.girl._id) });
  assert.equal(first.status, 201, JSON.stringify(first.json)); assert.ok(first.json.data.record.arrivedAt);
  assert.equal((await api('POST', `/sessions/${id}/arrivals`, c.t1T, { student: String(c.girl._id) })).status, 409);
  assert.equal((await api('POST', `/sessions/${id}/arrivals`, c.t1T, { student: String(c.boy._id), attendance: 'absent' })).status, 400);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await api('POST', `/sessions/${id}/arrivals`, c.t1T, { student: String(c.boy._id), attendance: 'late' })).status, 201);
  const firstAt = (await FollowUp.findOne({ report: id, student: c.girl._id })).arrivedAt;
  // الحفظ الجماعي لاحقًا لا يغيّر وقت الوصول الموثّق
  await api('PUT', `/sessions/${id}/attendance`, c.t1T, { records: [{ student: String(c.girl._id), attendance: 'present' }, { student: String(c.boy._id), attendance: 'late' }] });
  assert.equal((await FollowUp.findOne({ report: id, student: c.girl._id })).arrivedAt.getTime(), firstAt.getTime());
  // قبل إنهاء الجلسة لا يوجد ترشيح
  const early = await api('POST', '/awards/nominations', c.affairsT, { type: 'first_attendee', halaqa: String(c.h1._id), from: day, to: day });
  assert.equal(early.status, 200); assert.equal(early.json.data.candidates.length, 0);
  assert.equal((await api('PATCH', `/sessions/${id}`, c.t1T, { status: 'completed' })).status, 200);
  assert.equal((await api('POST', `/sessions/${id}/arrivals`, c.t1T, { student: String(c.boy._id) })).status, 400);
  const res = await api('POST', '/awards/nominations', c.affairsT, { type: 'first_attendee', halaqa: String(c.h1._id), from: day, to: day });
  assert.equal(res.status, 200); assert.equal(res.json.data.method, 'verified_arrival');
  assert.equal(res.json.data.candidates.length, 1); assert.equal(res.json.data.candidates[0].student.name, 'طالبة ثانية');
  assert.equal(res.json.data.candidates[0].metrics.firsts, 1);
  assert.equal(res.json.data.ineligible[0].ineligibleReason, 'لم يصل أولًا في أي جلسة');
  const award = await api('POST', '/awards', c.affairsT, { type: 'first_attendee', halaqa: String(c.h1._id), from: day, to: day, studentId: String(c.girl._id), method: 'auto' });
  assert.equal(award.status, 201, JSON.stringify(award.json)); assert.equal(award.json.data.title, 'أول الحاضرين');
});

test('first attendee ranking: firsts, then average position, ties shared', () => {
  const st = [{ id: 'a', name: 'أ' }, { id: 'b', name: 'ب' }, { id: 'c', name: 'ج' }];
  const t = (m) => new Date(Date.UTC(2026, 0, 1, 16, m));
  const r = rankFirstAttendees(st, [{ id: 1 }, { id: 2 }, { id: 3 }], [
    { session: 1, student: 'a', arrivedAt: t(1) }, { session: 1, student: 'b', arrivedAt: t(2) },
    { session: 2, student: 'b', arrivedAt: t(1) }, { session: 2, student: 'a', arrivedAt: t(3) },
    { session: 3, student: 'a', arrivedAt: t(1) }, { session: 3, student: 'b', arrivedAt: t(1) }, { session: 3, student: 'c', arrivedAt: t(5) },
  ]);
  assert.deepEqual(r.candidates.map((x) => [x.student.id, x.metrics.firsts, x.rank]), [['a', 2, 1], ['b', 2, 2]]);
  assert.equal(r.ineligible[0].student.id, 'c');
  assert.equal(rankFirstAttendees(st, [], []).ineligible[0].ineligibleReason, 'لا توجد جلسات مكتملة بتسجيل وصول فردي في هذه الفترة');
});
