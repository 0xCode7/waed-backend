// الحلقات الأونلاين: المواعيد التلقائية وربطها بالجلسة، ودخول طلاب مجموعات البرامج، وحساب الاستهلاك — بخادم وسائط وهمي
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../support/testServer');
const Halaqa = require('../../models/halaqaModel');
const HalaqaReport = require('../../models/halaqaReportModel');
const Student = require('../../models/studentModel');
const Enrollment = require('../../models/enrollmentModel');
const Notification = require('../../models/notificationModel');
const mongoose = require('mongoose');
const { LiveMeeting, LiveParticipation } = require('../../models/liveMeetingModel');
const media = require('../../utils/liveMedia');
const online = require('../../utils/onlineHalaqas');
const usage = require('../../utils/liveUsage');
const liveJobs = require('../../utils/liveJobs');
const { today, addDays } = require('../../utils/dates');
const { dateAtLocalTime } = require('../../utils/dailyEvaluation');

const ENV = { LIVEKIT_URL: 'http://127.0.0.1:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's', LIVE_AUDIENCE: 'all' };
const fake = { createRoom: async () => ({}), deleteRoom: async () => {}, sendData: async () => {}, listRooms: async () => [], listParticipants: async () => [], token: async () => 'tok' };
const c = {};
const api = (m, p, t, b) => h.api(m, p, { token: t, body: b });
const DAY = today();
const morning = dateAtLocalTime(DAY, '08:00');
const auto = (halaqa) => LiveMeeting.find({ halaqa: halaqa._id, autoKey: { $type: 'string' } }).sort('scheduledStart').lean();
const mkHalaqa = (name, extra = {}) => Halaqa.create({ name, teacher: c.t._id, days: [0, 1, 2, 3, 4, 5, 6], startTime: '20:00', deliveryMode: 'online', ...extra });

before(async () => {
  await h.start();
  Object.assign(process.env, ENV); media.setDriver(fake);
  const mk = async (k, phone, role) => { c[k] = await h.createUser({ name: `مستخدم ${k}`, phone, role }); c[`${k}T`] = (await h.login(phone)).token; };
  await mk('admin', '01000000951', 'admin'); await mk('t', '01100000951', 'teacher');
  await mk('p', '01200000951', 'parent'); await mk('p2', '01200000952', 'parent');
});
after(async () => { media.setDriver(null); for (const k of Object.keys(ENV)) delete process.env[k]; await h.stop(); });

test('meetings are prepared for today and tomorrow only for online halaqas, without duplicates', async () => {
  const on = await mkHalaqa('أونلاين'); const off = await mkHalaqa('حضوري', { deliveryMode: 'in_person' });
  const zoom = await mkHalaqa('خارجي', { meetingLink: 'https://example.com/x' }); const noTime = await mkHalaqa('بلا وقت', { startTime: undefined });
  await online.sync({ now: morning }); await online.sync({ now: morning });
  const list = await auto(on);
  assert.deepEqual(list.map((m) => m.scheduledStart.getTime()), [DAY, addDays(DAY, 1)].map((d) => dateAtLocalTime(d, '20:00').getTime()));
  assert.equal(list[0].settings.allowParents, true); assert.equal(String(list[0].host), String(c.t._id));
  for (const x of [off, zoom, noTime]) assert.equal((await auto(x)).length, 0, x.name);
  // إلغاء موعد لا يعيده
  await LiveMeeting.updateOne({ _id: list[0]._id }, { status: 'cancelled' });
  await online.sync({ now: morning });
  assert.equal((await auto(on)).length, 2);
});

test('changing the halaqa time, days or mode follows through; a host-edited meeting is left alone', async () => {
  const x = await mkHalaqa('تتغير'); await online.sync({ now: morning });
  const [first, second] = await auto(x);
  const custom = new Date(first.scheduledStart.getTime() + 30 * 60000);
  await LiveMeeting.updateOne({ _id: first._id }, { scheduledStart: custom });
  await Halaqa.updateOne({ _id: x._id }, { startTime: '21:00' }); await online.sync({ now: morning });
  const after1 = await auto(x);
  assert.equal(after1[0].scheduledStart.getTime(), custom.getTime());
  assert.equal(after1[1].scheduledStart.getTime(), second.scheduledStart.getTime() + 3600000);
  await Halaqa.updateOne({ _id: x._id }, { deliveryMode: 'in_person' });
  await online.sync({ now: morning, halaqaId: x._id });
  assert.deepEqual((await auto(x)).map((m) => String(m._id)), [String(first._id)]);
});

test('a manually scheduled meeting near the halaqa time is not duplicated', async () => {
  const x = await mkHalaqa('يدوي', { days: [new Date(`${DAY}T12:00:00Z`).getUTCDay()] });
  await LiveMeeting.create({ title: 'يدوي', type: 'halaqa', halaqa: x._id, scheduledStart: dateAtLocalTime(DAY, '20:15'), host: c.t._id, createdBy: c.t._id, roomName: 'r-manual' });
  await online.sync({ now: morning });
  assert.equal((await auto(x)).length, 0);
});

test('saving an online halaqa prepares its meetings; starting it opens and links the session', async () => {
  const made = await api('POST', '/halaqas', c.adminT, { name: 'من الإدارة', teacher: String(c.t._id), days: [0, 1, 2, 3, 4, 5, 6], startTime: '23:59', deliveryMode: 'online' });
  assert.equal(made.status, 201, JSON.stringify(made.json)); assert.equal(made.json.data.deliveryMode, 'online');
  const x = { _id: made.json.data._id };
  const m = (await auto(x)).find((i) => i.autoKey.endsWith(DAY)); assert.ok(m);
  const started = await api('POST', `/live/meetings/${m._id}/start`, c.tT);
  assert.equal(started.status, 200, JSON.stringify(started.json));
  const session = await HalaqaReport.findOne({ halaqa: x._id, day: DAY }).lean();
  assert.equal(session.status, 'open'); assert.equal(String(started.json.data.session), String(session._id));
  // زر البث من صفحة الجلسة يفتح نفس الغرفة
  assert.equal((await api('POST', `/live/sessions/${session._id}/start`, c.tT)).json.data._id, String(m._id));
  assert.equal((await api('PATCH', `/halaqas/${x._id}`, c.adminT, { deliveryMode: 'wrong' })).status, 400);
});

test('the reminder for a prepared meeting reaches the teacher and the parents, once', async () => {
  const x = await mkHalaqa('تذكير', { startTime: '23:59' });
  await Student.create({ fullName: 'ابن', age: 9, gender: 'male', parent: c.p._id, halaqa: x._id });
  await online.sync();
  const m = (await auto(x))[0];
  await LiveMeeting.updateOne({ _id: m._id }, { scheduledStart: new Date(Date.now() + 10 * 60000) });
  await liveJobs.reminders(); await liveJobs.reminders();
  const users = (await Notification.find({ key: new RegExp(`^live:${m._id}:reminder`) }).lean()).map((n) => String(n.user)).sort();
  assert.deepEqual(users, [String(c.t._id), String(c.p._id)].sort());
  await api('POST', `/live/meetings/${m._id}/start`, c.tT); await new Promise((r) => setTimeout(r, 150));
  const started = (await Notification.find({ key: new RegExp(`^live:${m._id}:started`) }).lean()).map((n) => String(n.user));
  assert.deepEqual(started.sort(), [String(c.p._id), String(c.admin._id)].sort()); // ولي الأمر مدعو، والإدارة للمتابعة
});

test('going live from the session page adopts the prepared meeting', async () => {
  const x = await mkHalaqa('من الجلسة', { startTime: '23:59' }); await online.sync();
  const m = (await auto(x)).find((i) => i.autoKey.endsWith(DAY));
  const s = await api('POST', '/sessions', c.tT, { halaqa: String(x._id) });
  const r = await api('POST', `/live/sessions/${s.json.data._id}/start`, c.tT);
  assert.equal(r.json.data._id, String(m._id)); assert.equal(r.json.data.status, 'live');
  assert.equal(await LiveMeeting.countDocuments({ halaqa: x._id, status: 'live' }), 1);
});

test('students enrolled in an online program group can enter; other families cannot', async () => {
  const group = await mkHalaqa('مجموعة برنامج', { program: new mongoose.Types.ObjectId(), startTime: '23:59' });
  const s = await Student.create({ fullName: 'ملتحق', age: 10, gender: 'male', parent: c.p._id });
  const out = await Student.create({ fullName: 'منسحب', age: 10, gender: 'male', parent: c.p2._id });
  await Enrollment.create({ student: s._id, program: group.program, group: group._id, status: 'enrolled' });
  await Enrollment.create({ student: out._id, program: group.program, group: group._id, status: 'withdrawn', open: false });
  await online.sync();
  const m = (await auto(group)).find((i) => i.autoKey.endsWith(DAY));
  await api('POST', `/live/meetings/${m._id}/start`, c.tT);
  assert.equal((await api('POST', `/live/meetings/${m._id}/join`, c.pT)).status, 200);
  assert.equal((await api('GET', `/live/meetings/${m._id}`, c.p2T)).status, 404);
  assert.ok((await api('GET', `/live/meetings/${m._id}/attendance`, c.tT)).json.data.students.some((r) => r.fullName === 'ملتحق'));
});

test('monthly usage counts connected minutes and alerts admins once', async () => {
  await LiveParticipation.deleteMany({});
  const now = new Date(Date.UTC(2026, 5, 15, 12)); const at = (d, hh, mm = 0, ss = 0) => new Date(Date.UTC(2026, d < 0 ? 4 : 5, Math.abs(d), hh, mm, ss));
  const x = await mkHalaqa('استهلاك', { deliveryMode: 'in_person' });
  const m = await LiveMeeting.create({ title: 'م', type: 'halaqa', halaqa: x._id, scheduledStart: at(10, 10), host: c.t._id, createdBy: c.t._id, roomName: 'r-use' });
  await LiveParticipation.create({ meeting: m._id, user: c.t._id, intervals: [
    { joinedAt: at(10, 10), leftAt: at(10, 11, 0, 5) }, // 61 (تقريب لأعلى)
    { joinedAt: at(-20, 10), leftAt: at(-20, 12) }, // الشهر السابق لا يُحسب
  ] });
  await LiveParticipation.create({ meeting: m._id, user: c.p._id, intervals: [{ joinedAt: new Date(now.getTime() - 19 * 60000), leftAt: null }] });
  process.env.LIVE_PLAN_MINUTES = '100';
  try {
    const u = await usage.monthUsage(now);
    assert.equal(u.used, 80); assert.equal(u.remaining, 20); assert.equal(u.percent, 80); assert.equal(u.top[0].name, 'استهلاك');
    assert.equal((await usage.alertAdmins(now)).sent, 1); assert.equal((await usage.alertAdmins(now)).sent, 0);
    assert.equal(await Notification.countDocuments({ user: c.admin._id, key: 'live_usage:2026-06:80' }), 1);
    assert.equal((await api('GET', '/live/ops', c.adminT)).json.data.usage.limit, 100);
    assert.equal((await api('GET', '/live/ops', c.tT)).status, 403);
  } finally { delete process.env.LIVE_PLAN_MINUTES; }
});
