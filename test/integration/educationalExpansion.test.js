const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../support/testServer');
const Halaqa = require('../../models/halaqaModel');
const Student = require('../../models/studentModel');
const ProgramType = require('../../models/programTypeModel');
const { AutomationRule, FormTemplate, ListeningAssignment } = require('../../models/educationalExpansionModel');

const c = {};
before(h.start); after(h.stop);
before(async () => {
  await h.start();
  c.admin = await h.createUser({ name: 'إدارة التوسع', phone: '01100000601', role: 'admin' });
  c.teacher = await h.createUser({ name: 'معلم مشارك', phone: '01100000602', role: 'teacher' });
  c.parent = await h.createUser({ name: 'ولي أمر التوسع', phone: '01100000603', role: 'parent' });
  c.AT = (await h.login('01100000601')).token; c.TT = (await h.login('01100000602')).token; c.PT = (await h.login('01100000603')).token;
  c.halaqa = await Halaqa.create({ name: 'حلقة القبول', teacher: c.teacher._id, status: 'active' });
  c.student = await Student.create({ fullName: 'طالب القبول', age: 10, gender: 'male', parent: c.parent._id, halaqa: c.halaqa._id });
  c.type = await ProgramType.create({ name: 'نوع قبول Phase 06', active: true });
});

test('audio adapter returns a Hafs ayah stream URL and rejects invalid editions', async () => {
  const ok = await h.api('GET', '/education-v2/audio/track?edition=ar.alafasy&ayah=1', { token: c.TT });
  assert.equal(ok.status, 200); assert.match(ok.json.data.url, /^https:\/\/cdn\.islamic\.network\/quran\/audio\/128\/ar\.alafasy\/1\.mp3$/);
  assert.equal((await h.api('GET', '/education-v2/audio/track?edition=https://evil.test&ayah=1', { token: c.TT })).status, 400);
});

test('listening assignment is idempotent and only completed repeats advance', async () => {
  const body = { student: c.student._id, reciter: 'ar.alafasy', reciterName: 'العفاسي', surah: 1, fromAyah: 1, toAyah: 7, repeats: 2, dueAt: new Date(Date.now() + 86400000), idempotencyKey: 'report:acceptance:1' };
  const one = await h.api('POST', '/education-v2/listening', { token: c.TT, body }); const two = await h.api('POST', '/education-v2/listening', { token: c.TT, body });
  assert.equal(one.status, 201); assert.equal(two.status, 201); assert.equal(String(one.json.data[0]._id), String(two.json.data[0]._id));
  assert.equal(await ListeningAssignment.countDocuments({ idempotencyKey: `report:acceptance:1:${c.student._id}` }), 1);
  const id = one.json.data[0]._id; await h.api('PATCH', `/education-v2/listening/${id}/progress`, { token: c.PT, body: { currentTime: 12 } });
  assert.equal((await ListeningAssignment.findById(id)).completedRepeats, 0);
  // Phase 07a: الاكتمال يُبنى من نقاط تأكيد انتهاء كل آية بالترتيب مع حد أدنى للزمن — نحاكي مرور الوقت
  await h.api('PATCH', `/education-v2/listening/${id}/progress`, { token: c.PT, body: { repeatCompleted: true, round: 1 } });
  assert.equal((await ListeningAssignment.findById(id)).completedRepeats, 0, 'manual completion is ignored');
  for (let ayah = 1; ayah <= 7; ayah += 1) {
    const doc = await ListeningAssignment.findById(id).lean();
    await ListeningAssignment.updateOne({ _id: id }, { $set: { [doc.roundAyahAt ? 'roundAyahAt' : 'roundStartedAt']: new Date(Date.now() - 60000) } });
    await h.api('PATCH', `/education-v2/listening/${id}/progress`, { token: c.PT, body: { round: 1, ayahEnded: ayah } });
  }
  assert.equal((await ListeningAssignment.findById(id)).completedRepeats, 1);
});

test('staff keeps platform role while participating contextually in a program', async () => {
  const created = await h.api('POST', '/programs', { token: c.AT, body: { name: 'برنامج المعلمين', type: c.type._id, audiences: ['teacher'], contextualMembers: [{ user: c.teacher._id, role: 'participant', required: true }] } });
  assert.equal(created.status, 201, JSON.stringify(created.json)); assert.equal(created.json.data.contextualMembers[0].role, 'participant');
  const mine = await h.api('GET', '/programs', { token: c.TT }); assert.equal(mine.status, 200); assert.ok(mine.json.data.some((x) => x.name === 'برنامج المعلمين'));
});

test('forms are versioned and unapproved evaluation/automation defaults stay off', async () => {
  const form = await h.api('POST', '/education-v2/forms', { token: c.AT, body: { name: 'تقييم تجريبي', purpose: 'supervision', mandatory: true, status: 'published', sections: [{ title: 'قسم', fields: [{ key: 'ready', label: 'الاستعداد', type: 'rating', required: true }] }] } });
  assert.equal(form.status, 201); assert.equal(form.json.data.status, 'draft'); assert.equal(form.json.data.mandatory, false);
  const updated = await h.api('PATCH', `/education-v2/forms/${form.json.data._id}`, { token: c.AT, body: { sections: [{ title: 'نسخة ثانية', fields: [] }] } });
  assert.equal(updated.json.data.currentVersion, 2); assert.equal(updated.json.data.versions.length, 2);
  const rule = await h.api('POST', '/education-v2/automation/rules', { token: c.AT, body: { name: 'قاعدة تجريبية', enabled: true, event: 'session.completed', action: 'notification.send', config: { recipients: ['teacher'], title: 'اكتملت جلسة {halaqa}' } } });
  assert.equal(rule.status, 201); assert.equal(rule.json.data.enabled, false);
  assert.equal(await FormTemplate.countDocuments({ status: 'published' }), 0); assert.equal(await AutomationRule.countDocuments({ enabled: true }), 0);
  assert.equal((await h.api('POST', '/education-v2/automation/rules', { token: c.TT, body: { name: 'ممنوع' } })).status, 403);
});
