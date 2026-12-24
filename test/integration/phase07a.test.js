// Phase 07a: نطاق واجبات الاستماع، التحقق من التقييمات، تقسيم الصفحات، وإشعارات مزايا التوسع التعليمي — بيانات وهمية.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../support/testServer');
const Halaqa = require('../../models/halaqaModel');
const Student = require('../../models/studentModel');
const ProgramType = require('../../models/programTypeModel');
const Notification = require('../../models/notificationModel');
const { ListeningAssignment, FormResponse, SupervisionVisit } = require('../../models/educationalExpansionModel');

before(h.start); after(h.stop);
const c = {};
const api = (m, p, t, b) => h.api(m, p, { token: t, body: b });
const listen = (extra = {}) => ({ reciter: 'ar.alafasy', reciterName: 'العفاسي', surah: 1, fromAyah: 1, toAyah: 7, repeats: 2, ...extra });

before(async () => {
  await h.start();
  const mk = async (k, phone, role) => { c[k] = await h.createUser({ name: `مستخدم ${k}`, phone, role }); c[`${k}T`] = (await h.login(phone)).token; };
  await mk('admin', '01000000701', 'admin');
  await mk('supA', '01100000701', 'supervisor');
  await mk('supB', '01100000702', 'supervisor');
  await mk('tA', '01100000703', 'teacher');
  await mk('tB', '01100000704', 'teacher');
  await mk('pA', '01200000701', 'parent');
  await mk('pB', '01200000702', 'parent');
  await mk('stuA', '01200000703', 'student');
  c.hA = await Halaqa.create({ name: 'حلقة أ', teacher: c.tA._id, supervisor: c.supA._id });
  c.hB = await Halaqa.create({ name: 'حلقة ب', teacher: c.tB._id, supervisor: c.supB._id });
  c.sA = await Student.create({ fullName: 'طالب أ', age: 10, gender: 'male', parent: c.pA._id, halaqa: c.hA._id, userAccount: c.stuA._id });
  c.sB = await Student.create({ fullName: 'طالب ب', age: 11, gender: 'male', parent: c.pB._id, halaqa: c.hB._id });
});

test('listening scope: teachers and supervisors see only their halaqat, families only their children', async () => {
  const a = await api('POST', '/education-v2/listening', c.tAT, listen({ students: [String(c.sA._id)] }));
  assert.equal(a.status, 201, JSON.stringify(a.json));
  const b = await api('POST', '/education-v2/listening', c.tBT, listen({ students: [String(c.sB._id)] }));
  assert.equal(b.status, 201);
  c.asgA = a.json.data[0]._id; c.asgB = b.json.data[0]._id;
  const ids = async (token) => (await api('GET', '/education-v2/listening', token)).json.data.map((x) => String(x._id));
  assert.deepEqual(await ids(c.tAT), [String(c.asgA)]);
  assert.deepEqual(await ids(c.supAT), [String(c.asgA)]);
  assert.deepEqual(await ids(c.supBT), [String(c.asgB)]);
  assert.deepEqual(await ids(c.pAT), [String(c.asgA)]);
  assert.deepEqual(await ids(c.stuAT), [String(c.asgA)]);
  assert.equal((await ids(c.adminT)).length, 2);
  // فلتر الطالب لا يوسّع النطاق
  assert.equal((await api('GET', `/education-v2/listening?student=${c.sB._id}`, c.tAT)).json.data.length, 0);
  for (const [token, id] of [[c.tAT, c.asgB], [c.supAT, c.asgB], [c.pAT, c.asgB], [c.stuAT, c.asgB]]) {
    assert.equal((await api('GET', `/education-v2/listening/${id}`, token)).status, 404);
  }
  const one = await api('GET', `/education-v2/listening/${c.asgA}`, c.pAT);
  assert.equal(one.status, 200); assert.equal(one.json.data.student.fullName, 'طالب أ'); assert.equal(one.json.data.state, 'not_started');
});

test('listening creation: no cross-halaqa targets, no fabricated completion, validated range', async () => {
  assert.equal((await api('POST', '/education-v2/listening', c.tAT, listen({ students: [String(c.sB._id)] }))).status, 403);
  assert.equal((await api('POST', '/education-v2/listening', c.tAT, listen({ halaqa: String(c.hB._id) }))).status, 403);
  assert.equal((await api('POST', '/education-v2/listening', c.supAT, listen({ students: [String(c.sA._id), String(c.sB._id)] }))).status, 403);
  assert.equal((await api('POST', '/education-v2/listening', c.pAT, listen({ students: [String(c.sA._id)] }))).status, 403);
  assert.equal((await api('POST', '/education-v2/listening', c.stuAT, listen({ students: [String(c.sA._id)] }))).status, 403);
  assert.equal((await api('POST', '/education-v2/listening', c.tAT, listen({ students: [String(c.sA._id)], toAyah: 8 }))).status, 400);
  assert.equal((await api('POST', '/education-v2/listening', c.tAT, listen({ students: [String(c.sA._id)], reciter: 'https://evil.test' }))).status, 400);
  // الحقول المحمية تُتجاهل، والحلقة تُشتق من الطالب
  const forged = await api('POST', '/education-v2/listening', c.tAT, listen({ students: [String(c.sA._id)], completedRepeats: 2, completedAt: new Date(), currentAyah: 7, halaqa: String(c.hB._id), assignedBy: String(c.admin._id) }));
  assert.equal(forged.status, 201);
  const doc = await ListeningAssignment.findById(forged.json.data[0]._id).lean();
  assert.equal(doc.completedRepeats, 0); assert.equal(doc.completedAt, undefined); assert.equal(doc.currentAyah, undefined);
  assert.equal(String(doc.halaqa), String(c.hA._id)); assert.equal(String(doc.assignedBy), String(c.tA._id));
  const whole = await api('POST', '/education-v2/listening', c.tAT, listen({ halaqa: String(c.hA._id) }));
  assert.equal(whole.status, 201); assert.equal(whole.json.data.length, 1);
  c.cleanup = [forged.json.data[0]._id, whole.json.data[0]._id];
});

test('listening range follows the riwayah of the chosen reciter', async () => {
  const make = (extra) => api('POST', '/education-v2/listening', c.tAT, listen({ students: [String(c.sA._id)], surah: 99, fromAyah: 1, ...extra }));
  // الزلزلة: 9 آيات عند ورش و8 عند حفص؛ البقرة: 285 عند ورش
  const warsh = await make({ reciter: 'ar.mp3quran.warsh.120', toAyah: 9 });
  assert.equal(warsh.status, 201);
  await ListeningAssignment.deleteOne({ _id: warsh.json.data[0]._id });
  assert.equal((await make({ reciter: 'ar.mp3quran.123', toAyah: 9 })).status, 400);
  assert.equal((await make({ reciter: 'ar.mp3quran.warsh.120', surah: 2, toAyah: 286 })).status, 400);
  assert.equal((await make({ reciter: 'ar.mp3quran.douri.269', surah: 67, toAyah: 5 })).status, 400, 'surah not offered by this reciter');
});

// يحاكي مرور الوقت بين نقاط التأكيد (الحد الأدنى من الخادم) دون انتظار حقيقي
const ago = (id, field) => ListeningAssignment.updateOne({ _id: id }, { $set: { [field]: new Date(Date.now() - 60000) } });
async function hear(path, token, id, round, ayahs) {
  const results = [];
  for (const ayah of ayahs) {
    const doc = await ListeningAssignment.findById(id).lean();
    await ago(id, doc.roundAyahAt ? 'roundAyahAt' : 'roundStartedAt');
    results.push((await api('PATCH', path, token, { round, ayahEnded: ayah })).json);
  }
  return results;
}

test('listening progress: only the family, ordered ayah checkpoints, minimum time, no manual completion', async () => {
  const path = `/education-v2/listening/${c.asgA}/progress`;
  assert.equal((await api('PATCH', path, c.tAT, { round: 1, ayahEnded: 1 })).status, 403);
  assert.equal((await api('PATCH', `/education-v2/listening/${c.asgB}/progress`, c.pAT, { round: 1, ayahEnded: 1 })).status, 404);
  const start = await api('PATCH', path, c.stuAT, { round: 1, currentTime: 0 });
  assert.equal(start.status, 200); assert.equal(start.json.counted, false);
  // لا يوجد تسجيل اكتمال يدوي: الحقول القديمة تُتجاهل تمامًا
  await ago(c.asgA, 'roundStartedAt');
  const manual = await api('PATCH', path, c.pAT, { round: 1, repeatCompleted: true, completedRepeats: 2, completedAt: new Date(), currentAyah: 7 });
  assert.equal(manual.json.counted, false); assert.equal(manual.json.accepted, false);
  // نقطة فورية بلا زمن كافٍ مرفوضة
  await api('PATCH', path, c.stuAT, { round: 1, ayahEnded: 1 });
  const instant = await api('PATCH', path, c.stuAT, { round: 1, ayahEnded: 2 });
  assert.equal(instant.json.accepted, false, 'second checkpoint without the minimum gap is rejected');
  // القفز للأمام وآخر آية مباشرة مرفوضان
  await ago(c.asgA, 'roundAyahAt');
  assert.equal((await api('PATCH', path, c.stuAT, { round: 1, ayahEnded: 7 })).json.accepted, false);
  assert.equal((await api('PATCH', path, c.stuAT, { round: 1, ayahEnded: 4 })).json.accepted, false);
  // رقم دورة خاطئ لا يتقدم
  assert.equal((await api('PATCH', path, c.stuAT, { round: 2, ayahEnded: 2 })).json.accepted, false);
  // الاستماع المتصل للمقطع يُتم الدورة مرة واحدة
  const r1 = await hear(path, c.stuAT, c.asgA, 1, [2, 3, 4, 5, 6, 7]);
  assert.ok(r1.every((x) => x.accepted)); assert.equal(r1.at(-1).counted, true);
  assert.equal((await ListeningAssignment.findById(c.asgA)).completedRepeats, 1);
  // الدورة التالية تبدأ لحظة انتهاء السابقة حتى لو لم يصل طلب «بداية» (سباق المشغل)
  assert.ok((await ListeningAssignment.findById(c.asgA).lean()).roundStartedAt, 'next round starts when the previous one ends');
  // تكرار آخر نقطة أو طلبات متزامنة لنفس الآية لا تُحتسب مرتين
  await hear(path, c.pAT, c.asgA, 2, [1, 2, 3, 4, 5, 6]);
  await ago(c.asgA, 'roundAyahAt');
  const both = await Promise.all([1, 2, 3].map(() => api('PATCH', path, c.pAT, { round: 2, ayahEnded: 7 })));
  assert.equal(both.filter((r) => r.json.counted).length, 1);
  const done = await ListeningAssignment.findById(c.asgA).lean();
  assert.equal(done.completedRepeats, 2); assert.ok(done.completedAt);
  // بعد الاكتمال لا يتغير شيء
  assert.equal((await api('PATCH', path, c.pAT, { round: 3, ayahEnded: 1 })).json.accepted, false);
});

test('overdue totals are computed on the server, beyond any page size', async () => {
  const base = { student: c.sA._id, halaqa: c.hA._id, assignedBy: c.tA._id, reciter: 'ar.alafasy', surah: 1, fromAyah: 1, toAyah: 1 };
  await ListeningAssignment.insertMany(Array.from({ length: 130 }, () => ({ ...base, dueAt: new Date(Date.now() - 86400000) })));
  await ListeningAssignment.insertMany(Array.from({ length: 3 }, () => ({ ...base, dueAt: new Date(Date.now() - 86400000), completedAt: new Date() })));
  const res = await api('GET', '/education-v2/listening?status=overdue&limit=1', c.tAT);
  assert.equal(res.json.pagination.total, 130);
  assert.equal(res.json.data[0].state, 'overdue');
  assert.equal((await api('GET', '/education-v2/listening?status=overdue&limit=1', c.tBT)).json.pagination.total, 0);
  await ListeningAssignment.deleteMany({ ...base, dueAt: { $lt: new Date() } });
});

test('listening management: staff can cancel within scope only', async () => {
  assert.equal((await api('PATCH', `/education-v2/listening/${c.asgB}`, c.tAT, { cancel: true })).status, 404);
  const ok = await api('PATCH', `/education-v2/listening/${c.cleanup[0]}`, c.tAT, { cancel: true });
  assert.equal(ok.status, 200); assert.equal(ok.json.data.state, 'cancelled');
  assert.equal((await api('PATCH', `/education-v2/listening/${c.cleanup[0]}/progress`, c.stuAT, { round: 1 })).status, 409);
  assert.equal((await api('GET', '/education-v2/listening?status=cancelled', c.tAT)).json.data.length, 1);
});

test('listening notifications: assignment and completion reach the right people once', async () => {
  const stu = await Notification.find({ user: c.stuA._id, type: 'listening' }).lean();
  const parent = await Notification.find({ user: c.pA._id, type: 'listening' }).lean();
  assert.ok(stu.some((n) => n.key === `listening:new:${c.asgA}:student` && n.link === '/dashboard/listening'));
  assert.ok(parent.some((n) => n.key === `listening:new:${c.asgA}:parent` && n.link === "/dashboard/listening"));
  assert.equal(await Notification.countDocuments({ user: c.tA._id, key: `listening:done:${c.asgA}:teacher` }), 1);
  // ولي الأمر هو من أكمل: لا يُشعَر نفسه
  assert.equal(await Notification.countDocuments({ user: c.pA._id, key: `listening:done:${c.asgA}:parent` }), 0);
  // لا إشعارات لطالب حلقة أخرى
  assert.equal(await Notification.countDocuments({ user: c.pB._id, key: `listening:new:${c.asgA}:parent` }), 0);
});

test('evaluation submissions follow role, form type, scope and the published version', async () => {
  const make = async (purpose, fields, audience = ['teacher']) => {
    const f = await api('POST', '/education-v2/forms', c.adminT, { name: `نموذج ${purpose}`, purpose, audience, sections: [{ title: 'قسم', fields }] });
    await api('PATCH', `/education-v2/forms/${f.json.data._id}`, c.adminT, { status: 'published' });
    return f.json.data._id;
  };
  const pre = await make('pre_session', [
    { key: 'ok', label: 'جاهز', type: 'boolean', required: true },
    { key: 'r', label: 'تقدير', type: 'rating', min: 1, max: 5 },
    { key: 'c', label: 'اختيار', type: 'choice', options: ['أ', 'ب'] },
    { key: 'l', label: 'قائمة', type: 'checklist', options: ['س', 'ص'] },
    { key: 'n', label: 'ملاحظة', type: 'text', allowNA: true },
  ]);
  const sup = await make('supervision', [{ key: 't', label: 'تجويد', type: 'rating' }]);
  const send = (token, id, body) => api('POST', `/education-v2/forms/${id}/responses`, token, body);
  const good = { answers: [{ key: 'ok', value: true }, { key: 'r', value: 4 }, { key: 'c', value: 'أ' }, { key: 'l', value: ['س'] }, { key: 'n', na: true }], subject: { kind: 'halaqa', id: String(c.hA._id) } };
  assert.equal((await send(c.tAT, pre, good)).status, 201);
  // الطالب وولي الأمر ممنوعون من القراءة والتعبئة
  for (const token of [c.pAT, c.stuAT]) {
    assert.equal((await api('GET', '/education-v2/forms', token)).status, 403);
    assert.equal((await send(token, pre, good)).status, 403);
  }
  // نوع النموذج يحدد الدور
  assert.equal((await send(c.supAT, pre, good)).status, 403);
  assert.equal((await send(c.tAT, sup, { answers: [] })).status, 403);
  // الموضوع ضمن النطاق
  assert.equal((await send(c.tAT, pre, { ...good, subject: { kind: 'halaqa', id: String(c.hB._id) } })).status, 403);
  assert.equal((await send(c.tAT, pre, { ...good, subject: { kind: 'user', id: String(c.tB._id) } })).status, 403);
  assert.equal((await send(c.supAT, sup, { answers: [{ key: 't', value: 3 }], subject: { kind: 'user', id: String(c.tB._id) } })).status, 403);
  assert.equal((await send(c.supAT, sup, { answers: [{ key: 't', value: 3 }], subject: { kind: 'user', id: String(c.tA._id) } })).status, 201);
  // الإجابات مطابقة للإصدار المنشور
  const bad = async (answers) => (await send(c.tAT, pre, { answers })).status;
  assert.equal(await bad([{ key: 'ok', value: true }, { key: 'zzz', value: 1 }]), 400);
  assert.equal(await bad([{ key: 'ok', value: true }, { key: 'ok', value: false }]), 400);
  assert.equal(await bad([{ key: 'ok', value: 'yes' }]), 400);
  assert.equal(await bad([{ key: 'ok', value: true }, { key: 'r', value: 9 }]), 400);
  assert.equal(await bad([{ key: 'ok', value: true }, { key: 'r', value: 2.5 }]), 400);
  assert.equal(await bad([{ key: 'ok', value: true }, { key: 'c', value: 'ج' }]), 400);
  assert.equal(await bad([{ key: 'ok', value: true }, { key: 'l', value: ['س', 'س'] }]), 400);
  assert.equal(await bad([{ key: 'ok', value: true }, { key: 'r', na: true }]), 400);
  assert.equal(await bad([{ key: 'ok', value: true }, { key: 'n', value: 'x'.repeat(2001) }]), 400);
  assert.equal(await bad([{ key: 'r', value: 3 }]), 400);
  // الإصدار القديم لا يُقبل بعد تحديث الأسئلة
  await api('PATCH', `/education-v2/forms/${pre}`, c.adminT, { sections: [{ title: 'قسم', fields: [{ key: 'new', label: 'جديد', type: 'boolean' }] }] });
  assert.equal((await send(c.tAT, pre, good)).status, 400);
  assert.equal((await send(c.tAT, pre, { answers: [{ key: 'new', value: true }] })).status, 201);
});

test('pagination: more than 200 records stay reachable with stable metadata and scope', async () => {
  const base = { student: c.sB._id, halaqa: c.hB._id, assignedBy: c.tB._id, reciter: 'ar.alafasy', surah: 1, fromAyah: 1, toAyah: 1 };
  await ListeningAssignment.insertMany(Array.from({ length: 230 }, (_, i) => ({ ...base, createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000) })));
  const first = await api('GET', '/education-v2/listening?limit=100', c.tBT);
  assert.equal(first.json.pagination.total, 231);
  assert.equal(first.json.pagination.pages, 3);
  assert.equal(first.json.data.length, 100);
  const seen = new Set();
  for (let page = 1; page <= 3; page += 1) {
    (await api('GET', `/education-v2/listening?limit=100&page=${page}`, c.tBT)).json.data.forEach((x) => seen.add(String(x._id)));
  }
  assert.equal(seen.size, 231, 'every record appears exactly once across pages');
  assert.equal((await api('GET', '/education-v2/listening?limit=5000', c.tBT)).json.pagination.limit, 100);
  // النطاق محفوظ مع الترقيم
  assert.equal((await api('GET', '/education-v2/listening?limit=100&page=3', c.tAT)).json.pagination.total, 3);

  await SupervisionVisit.insertMany(Array.from({ length: 205 }, (_, i) => ({ supervisor: c.supB._id, teacher: c.tB._id, halaqa: c.hB._id, mode: 'online', createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000) })));
  const visits = await api('GET', '/education-v2/supervision?page=3&limit=100', c.supBT);
  assert.equal(visits.json.pagination.total, 205); assert.equal(visits.json.data.length, 5);
  assert.equal((await api('GET', '/education-v2/supervision', c.supAT)).json.pagination.total, 0);

  const tpl = (await FormResponse.findOne().lean()).template;
  await FormResponse.insertMany(Array.from({ length: 210 }, () => ({ template: tpl, version: 1, respondent: c.tB._id, answers: [] })));
  const responses = await api('GET', '/education-v2/responses?page=3&limit=100', c.tBT);
  assert.equal(responses.json.pagination.total, 210); assert.equal(responses.json.data.length, 10);
});

test('supervision and training notifications without internal notes and without duplicates', async () => {
  const visit = await api('POST', '/education-v2/supervision', c.supAT, { halaqa: String(c.hA._id), mode: 'field', internalNotes: 'سري جدًا', improvement: [{ action: 'تحسين التصحيح' }] });
  assert.equal(visit.status, 201);
  const notes = await Notification.find({ user: c.tA._id, type: 'supervision' }).lean();
  assert.equal(notes.length, 1);
  assert.ok(!JSON.stringify(notes).includes('سري جدًا'));
  assert.equal(notes[0].link, '/dashboard/education?tab=supervision');
  const path = `/education-v2/supervision/${visit.json.data._id}/improvement/${visit.json.data.improvement[0]._id}`;
  await api('PATCH', path, c.tAT, { status: 'done' });
  await api('PATCH', path, c.tAT, { status: 'open' });
  await api('PATCH', path, c.tAT, { status: 'done' });
  assert.equal(await Notification.countDocuments({ user: c.supA._id, type: 'supervision' }), 1);

  const type = await ProgramType.create({ name: 'تدريب 07a', active: true });
  const program = await api('POST', '/programs', c.adminT, { name: 'برنامج تدريب', type: type._id, audiences: ['teacher'] });
  await api('POST', `/programs/${program.json.data._id}/participants`, c.adminT, { users: [String(c.tA._id)] });
  await api('POST', `/programs/${program.json.data._id}/participants`, c.adminT, { users: [String(c.tA._id)] });
  assert.equal(await Notification.countDocuments({ user: c.tA._id, type: 'training' }), 1);
  const member = (await api('GET', `/programs/${program.json.data._id}`, c.adminT)).json.data.contextualMembers.find((m) => m.role === 'participant');
  await api('PATCH', `/programs/${program.json.data._id}/participants/${member._id}`, c.adminT, { status: 'completed' });
  await api('PATCH', `/programs/${program.json.data._id}/participants/${member._id}`, c.adminT, { status: 'completed' });
  assert.equal(await Notification.countDocuments({ user: c.tA._id, type: 'training' }), 2);
});
