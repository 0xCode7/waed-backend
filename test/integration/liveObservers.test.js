// متابعة الإدارة والمشرف لاجتماعات WAED Live، وفلترة المواعيد باليوم، وضغط صفحات المصحف — بخادم وسائط وهمي
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../support/testServer');
const Halaqa = require('../../models/halaqaModel');
const Student = require('../../models/studentModel');
const Notification = require('../../models/notificationModel');
const { LiveMeeting } = require('../../models/liveMeetingModel');
const media = require('../../utils/liveMedia');
const liveJobs = require('../../utils/liveJobs');
const { today, addDays } = require('../../utils/dates');
const { dateAtLocalTime } = require('../../utils/dailyEvaluation');

const ENV = { LIVEKIT_URL: 'http://127.0.0.1:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's', LIVE_AUDIENCE: 'all' };
const fake = { createRoom: async () => ({}), deleteRoom: async () => {}, sendData: async () => {}, listRooms: async () => [], listParticipants: async () => [], token: async () => 'tok' };
const c = {};
const api = (m, p, t, b) => h.api(m, p, { token: t, body: b });
const wait = () => new Promise((r) => setTimeout(r, 200));
const got = async (id, kind) => {
  const names = new Map(['admin', 'sup', 'supB', 't', 'p'].map((k) => [String(c[k]._id), k]));
  return (await Notification.find({ key: new RegExp(`^live:${id}:${kind}:`) }).lean()).map((n) => [names.get(String(n.user)), n.title]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
};

before(async () => {
  await h.start();
  Object.assign(process.env, ENV); media.setDriver(fake);
  const mk = async (k, phone, role) => { c[k] = await h.createUser({ name: `مستخدم ${k}`, phone, role }); c[`${k}T`] = (await h.login(phone)).token; };
  await mk('admin', '01000000961', 'admin'); await mk('sup', '01100000961', 'supervisor'); await mk('supB', '01100000962', 'supervisor');
  await mk('t', '01100000963', 'teacher'); await mk('p', '01200000961', 'parent');
  c.h = await Halaqa.create({ name: 'حلقة', teacher: c.t._id, supervisor: c.sup._id, days: [1] });
  c.s = await Student.create({ fullName: 'طالب', age: 9, gender: 'male', parent: c.p._id, halaqa: c.h._id });
});
after(async () => { media.setDriver(null); for (const k of Object.keys(ENV)) delete process.env[k]; await h.stop(); });

test('admin and the halaqa supervisor follow a meeting from creation to its end, once each', async () => {
  const made = await api('POST', '/live/meetings', c.tT, { title: 'تسميع فردي', type: 'recitation_individual', halaqa: String(c.h._id), invitedStudents: [String(c.s._id)], scheduledStart: new Date(Date.now() + 3600000).toISOString(), settings: { allowParents: true } });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  const id = made.json.data._id;
  await wait();
  assert.deepEqual(await got(id, 'invite'), [['admin', 'اجتماع مباشر جديد'], ['p', 'دعوة إلى اجتماع مباشر'], ['sup', 'اجتماع مباشر جديد']]);
  await api('POST', `/live/meetings/${id}/start`, c.tT); await wait();
  assert.deepEqual((await got(id, 'started')).map((x) => x[0]), ['admin', 'p', 'sup']);
  await api('POST', `/live/meetings/${id}/end`, c.adminT); await wait();
  // من أنهى الاجتماع بنفسه لا يصله إشعار عنه، والأسرة لا يصلها ملخص المتابعة
  assert.deepEqual((await got(id, 'ended')).map((x) => x[0]), ['sup']);
});

test('a meeting that did not start alerts admin, supervisor and host once; rescheduling allows a new alert', async () => {
  const m = await LiveMeeting.create({ title: 'متأخر', type: 'halaqa', halaqa: c.h._id, scheduledStart: new Date(Date.now() - 12 * 60000), host: c.t._id, createdBy: c.t._id, roomName: 'r-late', reminderSentAt: new Date() });
  const early = await LiveMeeting.create({ title: 'لسه', type: 'halaqa', halaqa: c.h._id, scheduledStart: new Date(Date.now() - 5 * 60000), host: c.t._id, createdBy: c.t._id, roomName: 'r-early' });
  assert.equal((await liveJobs.reminders()).late, 1); assert.equal((await liveJobs.reminders()).late, 0);
  assert.deepEqual((await got(m._id, 'late')).map((x) => x[0]), ['admin', 'sup', 't']);
  assert.equal((await got(early._id, 'late')).length, 0);
  await LiveMeeting.updateOne({ _id: m._id }, { scheduledStart: new Date(Date.now() - 11 * 60000) });
  assert.equal((await liveJobs.reminders()).late, 1);
});

test('meetings can be listed by day with per-day counts inside the caller scope', async () => {
  const day = addDays(today(), 3);
  const mk = (title, d, time) => LiveMeeting.create({ title, type: 'halaqa', halaqa: c.h._id, scheduledStart: dateAtLocalTime(d, time), host: c.t._id, createdBy: c.t._id, roomName: `r-${title}` });
  await mk('first', day, '00:10'); await mk('last', day, '23:50'); await mk('next', addDays(day, 1), '00:05');
  const r = await api('GET', `/live/meetings?day=${day}&days=1`, c.adminT);
  assert.deepEqual(r.json.data.map((x) => x.title), ['first', 'last']);
  assert.equal(r.json.meta.days[day], 2); assert.equal(r.json.meta.days[addDays(day, 1)], 1);
  assert.deepEqual((await api('GET', `/live/meetings?day=${day}&days=1`, c.supBT)).json.meta.days, {});
  assert.equal((await api('GET', '/live/meetings?day=bad', c.adminT)).status, 400);
});
