// Phase 08 — WAED Live: الصلاحيات، دورة حياة الغرفة، التوكنات، الإدارة، الانتظار، الدردشة، الحضور، الأحداث، الفشل — بخادم وسائط وهمي.
// الاختبار الحقيقي متعدد المتصفحات مع خادم LiveKit محلي موثق في تقرير المرحلة.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../support/testServer');
const Halaqa = require('../../models/halaqaModel');
const Student = require('../../models/studentModel');
const Notification = require('../../models/notificationModel');
const AuditLog = require('../../models/auditLogModel');
const FollowUp = require('../../models/studentFollowUpModel');
const { LiveMeeting, LiveParticipation, LiveEvent } = require('../../models/liveMeetingModel');
const media = require('../../utils/liveMedia');
const events = require('../../utils/liveEvents');
const liveJobs = require('../../utils/liveJobs');

const c = {};
const api = (m, p, t, b) => h.api(m, p, { token: t, body: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// خادم وسائط وهمي يسجل النداءات
const fake = {
  calls: [], present: new Map(), down: false,
  reset() { this.calls = []; },
  rec(name, args) { if (this.down) throw new Error('connection refused'); this.calls.push({ name, args }); },
  async token(o) { this.rec('token', [o]); return `tok.${o.identity}.${o.sources.join('+')}`; },
  async createRoom(...a) { this.rec('createRoom', a); return {}; },
  async deleteRoom(...a) { this.rec('deleteRoom', a); },
  async listRooms() { this.rec('listRooms', []); return []; },
  async listParticipants(room) { this.rec('listParticipants', [room]); return [...(this.present.get(room) || [])].map((identity) => ({ identity, joinedAt: Math.floor(Date.now() / 1000) - 30 })); },
  async removeParticipant(...a) { this.rec('removeParticipant', a); },
  async mute(...a) { this.rec('mute', a); return 1; },
  async setPermissions(...a) { this.rec('setPermissions', a); },
  async sendData(...a) { this.rec('sendData', a); },
  async receiveWebhook(body, auth) { if (auth !== 'Bearer valid') throw new Error('invalid signature'); return JSON.parse(body); },
};
const LIVE_ENV = { LIVEKIT_URL: 'http://127.0.0.1:7880', LIVEKIT_API_KEY: 'test-key', LIVEKIT_API_SECRET: 'test-secret-test-secret-test-secret', LIVE_AUDIENCE: 'all' };
const disableLive = () => { for (const k of Object.keys(LIVE_ENV)) delete process.env[k]; };
const enableLive = () => Object.assign(process.env, LIVE_ENV);
const called = (name) => fake.calls.filter((x) => x.name === name);
let evN = 0;
const hook = (event, room, identity, extra = {}) => h.api('POST', '/live/webhook', {
  rawBody: JSON.stringify({ id: extra.id || `EV_${++evN}`, event, createdAt: extra.at || Math.floor(Date.now() / 1000), room: { name: room }, participant: identity ? { identity } : undefined }),
  headers: { 'Content-Type': 'application/webhook+json', Authorization: extra.auth || 'Bearer valid' },
});
const settle = async () => { await wait(60); await events.processPending(); };

before(async () => {
  await h.start();
  Object.assign(process.env, LIVE_ENV); // «مفعّل» = خادم وسائط مهيأ؛ النداءات نفسها للـdriver الوهمي
  media.setDriver(fake);
  const mk = async (k, phone, role) => { c[k] = await h.createUser({ name: `مستخدم ${k}`, phone, role }); c[`${k}T`] = (await h.login(phone)).token; };
  await mk('admin', '01000000901', 'admin');
  await mk('supA', '01100000901', 'supervisor');
  await mk('tA', '01100000902', 'teacher');
  await mk('tB', '01100000903', 'teacher');
  await mk('pA', '01200000901', 'parent');
  await mk('pB', '01200000902', 'parent');
  await mk('stu', '01200000903', 'student');
  await mk('stuB', '01200000904', 'student');
  c.hA = await Halaqa.create({ name: 'حلقة النور', teacher: c.tA._id, supervisor: c.supA._id, days: [0, 1, 2, 3, 4, 5, 6] });
  c.hB = await Halaqa.create({ name: 'حلقة الهدى', teacher: c.tB._id, days: [0, 1, 2, 3, 4, 5, 6] });
  c.sA = await Student.create({ fullName: 'أحمد علي', age: 10, gender: 'male', parent: c.pA._id, halaqa: c.hA._id, userAccount: c.stu._id });
  c.sA2 = await Student.create({ fullName: 'عمر علي', age: 9, gender: 'male', parent: c.pA._id, halaqa: c.hA._id });
  c.sB = await Student.create({ fullName: 'خالد حسن', age: 11, gender: 'male', parent: c.pB._id, halaqa: c.hB._id, userAccount: c.stuB._id });
});
after(async () => { media.setDriver(null); await h.stop(); });

test('L1: creation permissions, scope and recurrence', async () => {
  const soon = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  assert.equal((await api('POST', '/live/meetings', c.pAT, { title: 'محاولة', type: 'temporary', scheduledStart: soon })).status, 403);
  assert.equal((await api('POST', '/live/meetings', c.stuT, { title: 'محاولة', type: 'temporary', scheduledStart: soon })).status, 403);
  // معلم لا ينشئ لحلقة غيره ولا اجتماع طاقم
  assert.equal((await api('POST', '/live/meetings', c.tAT, { title: 'حلقة غيري', type: 'halaqa', halaqa: String(c.hB._id), scheduledStart: soon })).status, 403);
  assert.equal((await api('POST', '/live/meetings', c.tAT, { title: 'طاقم', type: 'staff', audienceRoles: ['teacher'], scheduledStart: soon })).status, 403);
  assert.equal((await api('POST', '/live/meetings', c.tAT, { title: 'تسميع', type: 'recitation_individual', invitedStudents: [String(c.sB._id)], scheduledStart: soon })).status, 403);
  // دعوة ولي أمر مباشرة مرفوضة (المدعوون الصريحون من الطاقم فقط)
  assert.equal((await api('POST', '/live/meetings', c.tAT, { title: 'مؤقت', type: 'temporary', invitedUsers: [String(c.pA._id)], scheduledStart: soon })).status, 400);
  assert.equal((await api('POST', '/live/meetings', c.tAT, { title: 'ماضي', type: 'halaqa', halaqa: String(c.hA._id), scheduledStart: new Date(Date.now() - 3600e3).toISOString() })).status, 400);
  const ok = await api('POST', '/live/meetings', c.tAT, { title: 'حلقة النور المباشرة', type: 'halaqa', halaqa: String(c.hA._id), scheduledStart: soon, repeatWeeks: 3 });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  assert.equal(ok.json.meta.count, 3);
  const all = await LiveMeeting.find({ series: ok.json.data.series }).sort('scheduledStart').lean();
  assert.equal(all.length, 3);
  assert.equal(all[1].scheduledStart - all[0].scheduledStart, 7 * 24 * 3600e3);
  assert.equal(all[0].settings.speakingMode, 'restricted');
  c.halaqaMeeting = String(all[0]._id);
  c.later = String(all[1]._id);
  // دعوات: الطالب وولي الأمر والمشرف — وليس الطالب في حلقة أخرى
  await wait(100);
  const invited = await Notification.find({ key: `live:${c.halaqaMeeting}:invite:` }).distinct('user');
  const set = new Set(invited.map(String));
  assert.ok(set.has(String(c.stu._id)) && set.has(String(c.supA._id)));
  assert.ok(set.has(String(c.pA._id)), 'parents accompany their children by default in halaqa rooms');
  assert.ok(!set.has(String(c.stuB._id)) && !set.has(String(c.pB._id)));
  // المضيف يقدر يقفل حضور ولي الأمر لهذا الاجتماع ثم يعيده
  assert.equal((await api('PATCH', `/live/meetings/${c.halaqaMeeting}`, c.tAT, { settings: { allowParents: false } })).json.data.settings.allowParents, false);
  assert.equal((await api('GET', `/live/meetings/${c.halaqaMeeting}`, c.pAT)).status, 404);
  const pat = await api('PATCH', `/live/meetings/${c.halaqaMeeting}`, c.tAT, { settings: { allowParents: true } });
  assert.equal(pat.status, 200); assert.equal(pat.json.data.settings.allowParents, true);
  assert.equal(pat.json.data.settings.speakingMode, 'restricted', 'other settings untouched');
  assert.ok(await AuditLog.exists({ action: 'live.create' }));
});

test('L2: visibility is scoped and does not reveal other rooms', async () => {
  const list = (t, tab = 'upcoming') => api('GET', `/live/meetings?tab=${tab}`, t);
  assert.equal((await list(c.stuT)).json.data.length, 3);
  assert.equal((await list(c.pAT)).json.data.length, 3, 'halaqa rooms are open to parents by default');
  assert.equal((await list(c.pBT)).json.data.length, 0);
  assert.equal((await list(c.stuBT)).json.data.length, 0);
  assert.equal((await list(c.tBT)).json.data.length, 0);
  assert.equal((await list(c.supAT)).json.data.length, 3);
  assert.equal((await list(c.adminT)).json.data.length, 3);
  // نفس 404 للمعرف غير الموجود والمعرف خارج النطاق
  const foreign = await api('GET', `/live/meetings/${c.halaqaMeeting}`, c.stuBT);
  const missing = await api('GET', '/live/meetings/0123456789abcdef01234567', c.stuBT);
  assert.equal(foreign.status, 404); assert.equal(missing.status, 404);
  assert.equal(foreign.json.message, missing.json.message);
  assert.equal((await api('POST', `/live/meetings/${c.halaqaMeeting}/join`, c.stuBT)).status, 404);
  // تفاصيل المدعوين للمدير فقط
  const asStudent = await api('GET', `/live/meetings/${c.halaqaMeeting}`, c.stuT);
  assert.equal(asStudent.json.data.invitedStudents, undefined);
  assert.equal(asStudent.json.data.me.moderator, false);
  assert.equal((await api('GET', `/live/meetings/${c.halaqaMeeting}`, c.supAT)).json.data.me.moderator, true);
});

test('L3: join before start, start, token grants by role, media failure changes nothing', async () => {
  const id = c.halaqaMeeting;
  const early = await api('POST', `/live/meetings/${id}/join`, c.stuT);
  assert.equal(early.status, 409); assert.equal(early.json.code, 'NOT_STARTED');
  assert.equal((await api('POST', `/live/meetings/${id}/start`, c.stuT)).status, 403);
  fake.down = true;
  const failed = await api('POST', `/live/meetings/${id}/start`, c.tAT);
  fake.down = false;
  assert.equal(failed.status, 503);
  assert.equal((await LiveMeeting.findById(id).lean()).status, 'scheduled', 'no state change when media is down');
  fake.reset();
  const started = await api('POST', `/live/meetings/${id}/start`, c.tAT);
  assert.equal(started.status, 200); assert.equal(started.json.data.status, 'live');
  assert.equal(called('createRoom').length, 1);
  // المعلم: كل المصادر. الطالب في الوضع المقيد: لا ميكروفون ولا كاميرا (الافتراضي)
  const t = await api('POST', `/live/meetings/${id}/join`, c.tAT);
  assert.deepEqual(t.json.data.sources.sort(), ['camera', 'microphone', 'screen_share', 'screen_share_audio']);
  const s = await api('POST', `/live/meetings/${id}/join`, c.stuT);
  assert.equal(s.status, 200); assert.deepEqual(s.json.data.sources, []);
  const tok = called('token').at(-1).args[0];
  assert.equal(tok.canPublishData, false, 'clients never publish data directly');
  assert.ok(tok.ttl <= 600);
  const p = await api('POST', `/live/meetings/${id}/join`, c.pAT);
  assert.equal(p.status, 200);
  assert.match(called('token').at(-1).args[0].name, /ولي أمر/);
  assert.equal((await LiveParticipation.findOne({ meeting: id, user: c.pA._id }).lean()).companion, true);
  await wait(100);
  assert.ok(await Notification.exists({ user: c.stu._id, type: 'live', key: new RegExp(`^live:${id}:started`) }));
});

test('L4: moderation is server-enforced, audited, and never unmutes', async () => {
  const id = c.halaqaMeeting;
  const mod = (t, body) => api('POST', `/live/meetings/${id}/moderate`, t, body);
  assert.equal((await mod(c.stuT, { action: 'mute', target: String(c.tA._id) })).status, 403);
  assert.equal((await mod(c.tBT, { action: 'lock' })).status, 404, 'out of scope looks missing');
  assert.equal((await mod(c.tAT, { action: 'mute', target: String(c.tA._id) })).status, 403, 'host cannot be muted');
  // رفع اليد ثم منح التحدث
  assert.equal((await api('POST', `/live/meetings/${id}/hand`, c.stuT, { raised: true })).status, 200);
  let st = (await api('GET', `/live/meetings/${id}/state`, c.tAT)).json.data;
  assert.equal(st.hands.length, 1);
  fake.reset();
  assert.equal((await mod(c.tAT, { action: 'speak_grant', target: String(c.stu._id) })).status, 200);
  const perm = called('setPermissions').at(-1).args;
  assert.equal(perm[1], String(c.stu._id)); assert.deepEqual(perm[2].sources, ['microphone']);
  assert.ok(called('sendData').some((x) => x.args[2].topic === 'waed-state'));
  st = (await api('GET', `/live/meetings/${id}/state`, c.stuT)).json.data;
  assert.equal(st.hands.length, 0); assert.deepEqual(st.me.sources, ['microphone']);
  assert.equal(st.waiting, undefined, 'waiting list is for moderators only');
  // كتم: إجراء كتم فقط
  assert.equal((await mod(c.tAT, { action: 'mute', target: String(c.stu._id), source: 'microphone' })).status, 200);
  assert.deepEqual(called('mute').at(-1).args, [`waed-${id}`, String(c.stu._id), 'microphone']);
  assert.equal((await mod(c.tAT, { action: 'unmute', target: String(c.stu._id) })).status, 400);
  // دور التسميع
  await mod(c.tAT, { action: 'queue_add', target: String(c.stu._id) });
  assert.equal((await mod(c.tAT, { action: 'queue_add', target: String(c.stu._id) })).status, 409);
  await mod(c.tAT, { action: 'queue_next' });
  st = (await api('GET', `/live/meetings/${id}/state`, c.tAT)).json.data;
  assert.equal(String(st.currentReciter.user), String(c.stu._id)); assert.equal(st.queue.length, 0);
  assert.equal((await mod(c.tAT, { action: 'reference', reference: { surah: 2, ayah: 255 } })).status, 200);
  assert.equal((await mod(c.tAT, { action: 'reference', reference: { surah: 200 } })).status, 400);
  assert.equal((await api('GET', `/live/meetings/${id}/state`, c.stuT)).json.data.reference.surah, 2);
  // وضع التحدث المفتوح يطبق على كل المتصلين
  assert.equal((await mod(c.tAT, { action: 'speaking_mode', mode: 'open' })).status, 200);
  assert.ok(await AuditLog.exists({ action: 'live.speak_grant' }));
  assert.ok(await AuditLog.exists({ action: 'live.mute' }));
  assert.ok(await AuditLog.exists({ action: 'live.speaking_mode' }));
});

test('L5: chat is room-wide through the server, moderated, and not stored', async () => {
  const id = c.halaqaMeeting;
  fake.reset();
  const sent = await api('POST', `/live/meetings/${id}/chat`, c.stuT, { text: 'السلام عليكم' });
  assert.equal(sent.status, 201);
  const pkt = called('sendData').at(-1).args;
  assert.equal(pkt[2].topic, 'chat'); assert.equal(pkt[2].to, undefined, 'never addressed to one person');
  assert.equal(pkt[1].msg.from, String(c.stu._id), 'sender stamped by the server');
  assert.equal((await api('POST', `/live/meetings/${id}/chat`, c.stuBT, { text: 'x' })).status, 404);
  await api('POST', `/live/meetings/${id}/moderate`, c.tAT, { action: 'chat_off' });
  assert.equal((await api('POST', `/live/meetings/${id}/chat`, c.stuT, { text: 'مرحبا' })).status, 403);
  assert.equal((await api('POST', `/live/meetings/${id}/chat`, c.tAT, { text: 'تنبيه' })).status, 201);
  await api('POST', `/live/meetings/${id}/moderate`, c.tAT, { action: 'chat_on' });
  const del = await api('POST', `/live/meetings/${id}/moderate`, c.tAT, { action: 'chat_delete', messageId: sent.json.data.id });
  assert.equal(del.status, 200);
  const st = (await api('GET', `/live/meetings/${id}/state`, c.stuT)).json.data;
  assert.equal(st.chat.some((m) => m.id === sent.json.data.id), false);
  const mongoose = require('mongoose');
  assert.equal(await mongoose.connection.db.collection('livemeetings').countDocuments({ 'state.chat': { $exists: true } }), 0);
});

test('L6: webhooks are verified, idempotent and build attendance intervals', async () => {
  const id = c.halaqaMeeting; const room = `waed-${id}`;
  assert.equal((await hook('participant_joined', room, String(c.stu._id), { auth: 'Bearer forged' })).status, 401);
  const t0 = Math.floor(Date.now() / 1000) - 600;
  assert.equal((await hook('participant_joined', room, String(c.stu._id), { id: 'J1', at: t0 })).status, 200);
  assert.equal((await hook('participant_joined', room, String(c.stu._id), { id: 'J1', at: t0 })).status, 200); // مكرر
  await hook('participant_joined', room, String(c.tA._id), { at: t0 - 60 });
  await settle();
  assert.equal(await LiveEvent.countDocuments({ eventId: 'J1' }), 1);
  let p = await LiveParticipation.findOne({ meeting: id, user: c.stu._id }).lean();
  assert.equal(p.intervals.length, 1); assert.equal(p.joinCount, 1);
  // انضمام مكرر بحدث مختلف ← لا فترة ثانية
  await hook('participant_joined', room, String(c.stu._id), { at: t0 + 5 });
  await hook('participant_connection_aborted', room, String(c.stu._id), { at: t0 + 300 });
  await hook('participant_joined', room, String(c.stu._id), { at: t0 + 320 });
  await settle();
  p = await LiveParticipation.findOne({ meeting: id, user: c.stu._id }).lean();
  assert.equal(p.intervals.length, 2); assert.equal(p.totalSeconds, 300); assert.equal(p.disconnects, 1);
  // هوية لم تأخذ توكنًا من واعد ← طرد
  fake.reset();
  await hook('participant_joined', room, String(c.stuB._id));
  await settle();
  assert.ok(called('removeParticipant').some((x) => x.args[1] === String(c.stuB._id)));
  // هوية غريبة (ليست حساب واعد) ← تُطرد ومغادرتها لا تفشل المعالجة
  await hook('participant_joined', room, 'intruder', { id: 'X1' });
  await hook('participant_left', room, 'intruder', { id: 'X2' });
  await settle();
  assert.equal((await LiveEvent.findOne({ eventId: 'X1' }).lean()).error, 'kicked');
  assert.equal((await LiveEvent.findOne({ eventId: 'X2' }).lean()).status, 'processed');
});

test('L7: removed users are kicked, cannot get tokens, and are re-kicked on rejoin', async () => {
  const id = c.halaqaMeeting; const room = `waed-${id}`;
  fake.reset();
  assert.equal((await api('POST', `/live/meetings/${id}/moderate`, c.supAT, { action: 'remove', target: String(c.pA._id) })).status, 200);
  assert.ok(called('removeParticipant').some((x) => x.args[1] === String(c.pA._id)));
  const again = await api('POST', `/live/meetings/${id}/join`, c.pAT);
  assert.equal(again.status, 403);
  // توكن قديم ما زال صالحًا على الخادم المستضاف ذاتيًا ← يُطرد عند الانضمام
  fake.reset();
  await hook('participant_joined', room, String(c.pA._id));
  await settle();
  assert.ok(called('removeParticipant').some((x) => x.args[1] === String(c.pA._id)));
  assert.ok(await AuditLog.exists({ action: 'live.remove' }));
  assert.equal((await api('POST', `/live/meetings/${id}/hand`, c.pAT, { raised: true })).status, 403);
  assert.equal((await api('POST', `/live/meetings/${id}/chat`, c.pAT, { text: 'x' })).status, 403);
  assert.deepEqual((await api('GET', `/live/meetings/${id}/state`, c.pAT)).json.data.chat, [], 'removed user cannot read chat');
  // المصالحة تطرد أيضًا لو فات الحدث
  fake.present.set(room, new Set([String(c.tA._id), String(c.pA._id)]));
  fake.reset();
  const r = await events.reconcile();
  assert.ok(r.kicked >= 1);
  fake.present.delete(room);
});

test('L8: waiting room and lock', async () => {
  const soon = new Date(Date.now() + 5 * 60e3).toISOString();
  const m = await api('POST', '/live/meetings', c.tAT, { title: 'تسميع فردي', type: 'recitation_individual', invitedStudents: [String(c.sA._id)], scheduledStart: soon, settings: { waitingRoom: true } });
  assert.equal(m.status, 201);
  const id = m.json.data._id;
  await api('POST', `/live/meetings/${id}/start`, c.tAT);
  const w = await api('POST', `/live/meetings/${id}/join`, c.stuT);
  assert.equal(w.status, 202); assert.equal(w.json.data.waiting, true);
  assert.equal(called('token').filter((x) => x.args[0].identity === String(c.stu._id) && x.args[0].room === `waed-${id}`).length, 0, 'no media before admission');
  const poll = api('GET', `/live/meetings/${id}/admission?wait=10`, c.stuT);
  await wait(150);
  const st = (await api('GET', `/live/meetings/${id}/state`, c.tAT)).json.data;
  assert.equal(st.waiting.length, 1);
  await api('POST', `/live/meetings/${id}/moderate`, c.tAT, { action: 'admit', target: String(c.stu._id) });
  assert.equal((await poll).json.data.status, 'admitted');
  assert.equal((await api('POST', `/live/meetings/${id}/join`, c.stuT)).status, 200);
  // القفل يمنع غير المقبولين
  await api('POST', `/live/meetings/${id}/moderate`, c.tAT, { action: 'lock' });
  const locked = await api('POST', `/live/meetings/${id}/join`, c.pAT);
  assert.equal(locked.status, 423);
  assert.equal((await api('POST', `/live/meetings/${id}/join`, c.stuT)).status, 200, 'admitted user can reconnect while locked');
  c.recMeeting = id;
});

test('L9: attendance summary suggests, never overwrites; review applies through the session endpoint', async () => {
  // جلسة تعليمية + جلسة مباشرة مرتبطة
  const opened = await api('POST', '/sessions', c.tAT, { halaqa: String(c.hA._id) });
  const sessionId = opened.json.data._id;
  c.sessionId = sessionId;
  await api('PUT', `/sessions/${sessionId}/students/${c.sA2._id}`, c.tAT, { attendance: 'excused' });
  const s = await api('POST', `/live/sessions/${sessionId}/start`, c.tAT);
  assert.equal(s.status, 200, JSON.stringify(s.json));
  const id = s.json.data._id;
  assert.equal((await api('POST', `/live/sessions/${sessionId}/start`, c.tAT)).json.data._id, id, 'one live meeting per session');
  assert.equal((await api('GET', `/live/meetings/${id}`, c.pAT)).json.data?.me.canJoin, true, 'parent of a halaqa student can join a session broadcast');
  assert.equal((await api('GET', `/live/meetings/${id}`, c.pBT)).status, 404, 'other halaqa parents cannot see it');
  assert.equal((await api('POST', `/live/sessions/${sessionId}/start`, c.tBT)).status, 404);
  await api('POST', `/live/meetings/${id}/join`, c.stuT);
  await LiveMeeting.updateOne({ _id: id }, { $set: { startedAt: new Date(Date.now() - 20 * 60e3) } });
  await hook('participant_joined', `waed-${id}`, String(c.stu._id), { at: Math.floor(Date.now() / 1000) - 19 * 60 });
  await settle();
  const before = await FollowUp.find({ report: sessionId }).lean();
  const a = await api('GET', `/live/meetings/${id}/attendance`, c.tAT);
  assert.equal(a.status, 200);
  const row = (sid) => a.json.data.students.find((x) => String(x.student) === String(sid));
  assert.equal(row(c.sA._id).suggested, 'present');
  assert.equal(row(c.sA2._id).suggested, 'absent');
  assert.equal(row(c.sA2._id).official, 'excused', 'manual decision shown alongside');
  assert.deepEqual(await FollowUp.find({ report: sessionId }).lean(), before, 'no automatic writes');
  assert.equal((await api('GET', `/live/meetings/${id}/attendance`, c.stuT)).status, 403);
  // المعلم يعتمد عبر نقطة الحضور القائمة
  const saved = await api('PUT', `/sessions/${sessionId}/attendance`, c.tAT, { records: [{ student: String(c.sA._id), attendance: 'present', source: 'live_review' }] });
  assert.equal(saved.status, 200);
  assert.equal((await FollowUp.findOne({ report: sessionId, student: c.sA._id }).lean()).attendanceSource, 'live_review');
  assert.equal((await FollowUp.findOne({ report: sessionId, student: c.sA2._id }).lean()).attendance, 'excused');
  assert.equal((await api('POST', `/live/meetings/${id}/attendance-reviewed`, c.tAT)).status, 200);
  // الإنهاء يغلق الفترات المفتوحة
  assert.equal((await api('POST', `/live/meetings/${id}/end`, c.tAT)).status, 200);
  await wait(200); await events.processPending();
  const open = await LiveParticipation.countDocuments({ meeting: id, intervals: { $elemMatch: { leftAt: null } } });
  assert.equal(open, 0);
  assert.equal((await api('POST', `/live/meetings/${id}/join`, c.stuT)).status, 403);
  assert.equal((await api('POST', `/live/meetings/${id}/end`, c.tAT)).status, 409);
});

test('L10: reschedule, cancel, reminders, housekeeping, staff rooms and ops', async () => {
  // إعادة الجدولة تُرسل إشعار تغيير؛ الإلغاء يمنع الدخول
  const newTime = new Date(Date.now() + 10 * 60e3);
  const upd = await api('PATCH', `/live/meetings/${c.later}`, c.tAT, { scheduledStart: newTime.toISOString() });
  assert.equal(upd.status, 200);
  assert.equal((await api('PATCH', `/live/meetings/${c.later}`, c.stuT, { title: 'x' })).status, 403);
  await wait(100);
  assert.ok(await Notification.exists({ user: c.stu._id, key: `live:${c.later}:change:${newTime.getTime()}` }));
  const r1 = await liveJobs.reminders(); const r2 = await liveJobs.reminders();
  assert.ok(r1.sent >= 1); assert.equal(r2.sent, 0, 'reminder sent once');
  assert.equal((await api('POST', `/live/meetings/${c.later}/cancel`, c.tAT)).status, 200);
  assert.equal((await api('POST', `/live/meetings/${c.later}/join`, c.stuT)).status, 403);
  // اجتماع طاقم: لا يراه الطالب أو ولي الأمر
  const staff = await api('POST', '/live/meetings', c.supAT, { title: 'اجتماع المعلمين', type: 'staff', audienceRoles: ['teacher'], scheduledStart: new Date(Date.now() + 3600e3).toISOString() });
  assert.equal(staff.status, 201);
  assert.ok((await api('GET', '/live/meetings', c.tBT)).json.data.some((m) => m._id === staff.json.data._id));
  assert.equal((await api('GET', `/live/meetings/${staff.json.data._id}`, c.stuT)).status, 404);
  assert.equal((await api('GET', `/live/meetings/${staff.json.data._id}`, c.pAT)).status, 404);
  // غرفة جارية تجاوزت مدتها كثيرًا ← تنتهي تلقائيًا
  await LiveMeeting.updateOne({ _id: c.recMeeting }, { $set: { scheduledStart: new Date(Date.now() - 6 * 3600e3), startedAt: new Date(Date.now() - 6 * 3600e3) } });
  const hk = await liveJobs.housekeeping();
  assert.ok(hk.ended >= 1);
  assert.equal((await LiveMeeting.findById(c.recMeeting).lean()).endReason, 'expired');
  // التشغيل للإدارة فقط
  assert.equal((await api('GET', '/live/ops', c.tAT)).status, 403);
  const ops = await api('GET', '/live/ops', c.adminT);
  assert.equal(ops.status, 200); assert.equal(ops.json.data.media.configured, true);
  // التحليلات
  const an = await api('GET', '/analytics/overview', c.adminT);
  assert.equal(an.status, 200); assert.ok(an.json.data.live.held >= 1);
});

test('L11: startForSession leaves no orphan meeting when the media server fails or a race happens', async () => {
  const sid = c.sessionId;
  const active = () => LiveMeeting.countDocuments({ session: sid, status: { $in: ['scheduled', 'live'] } });
  assert.equal(await active(), 0);
  const before = await LiveMeeting.countDocuments();
  fake.down = true;
  const failed = await api('POST', `/live/sessions/${sid}/start`, c.tAT);
  fake.down = false;
  assert.equal(failed.status, 503);
  assert.equal(await LiveMeeting.countDocuments(), before, 'no meeting written when the room cannot be created');
  // سباق: مدير آخر يفتح جلسة مباشرة لنفس الجلسة أثناء إنشاء غرفتنا ← تُحذف غرفتنا ونستخدم اجتماعه
  const original = fake.createRoom;
  let ourRoom = null;
  fake.createRoom = async (name, o) => {
    ourRoom = name;
    fake.createRoom = original;
    const mongoose = require('mongoose');
    const _id = new mongoose.Types.ObjectId();
    await LiveMeeting.create({ _id, roomName: `waed-${_id}`, title: 'منافس', type: 'halaqa', halaqa: c.hA._id, session: sid, scheduledStart: new Date(), host: c.supA._id, createdBy: c.supA._id, status: 'live', startedAt: new Date() });
    return original.call(fake, name, o);
  };
  fake.reset();
  const raced = await api('POST', `/live/sessions/${sid}/start`, c.tAT);
  assert.equal(raced.status, 200, JSON.stringify(raced.json));
  assert.equal(raced.json.data.title, 'منافس');
  assert.ok(called('deleteRoom').some((x) => x.args[0] === ourRoom), 'our orphan room is deleted');
  assert.equal(await active(), 1);
  await api('POST', `/live/meetings/${raced.json.data._id}/end`, c.supAT);
  // النجاح: الاجتماع يُكتب «جاريًا» مباشرة (لا مرحلة مجدول)
  const ok = await api('POST', `/live/sessions/${sid}/start`, c.tAT);
  assert.equal(ok.status, 200); assert.equal(ok.json.data.status, 'live');
  await api('POST', `/live/meetings/${ok.json.data._id}/end`, c.tAT);
});

test('L12: allowParents defaults: on for halaqa and individual recitation, and the host can change it', async () => {
  const soon = new Date(Date.now() + 2 * 3600e3).toISOString();
  const mk = (type, extra = {}) => api('POST', '/live/meetings', c.adminT, { title: `افتراضي ${type}`, type, scheduledStart: soon, ...extra });
  const cases = {
    recitation_individual: [{ invitedStudents: [String(c.sA._id)] }, true],
    recitation_group: [{ invitedStudents: [String(c.sA._id), String(c.sA2._id)] }, false],
    halaqa: [{ halaqa: String(c.hA._id) }, true],
    temporary: [{ invitedStudents: [String(c.sA._id)] }, false],
    staff: [{ audienceRoles: ['teacher'] }, false],
  };
  for (const [type, [extra, expected]] of Object.entries(cases)) {
    const r = await mk(type, extra);
    assert.equal(r.status, 201, `${type}: ${JSON.stringify(r.json)}`);
    assert.equal(r.json.data.settings.allowParents, expected, type);
    if (type === 'recitation_individual') {
      const off = await api('PATCH', `/live/meetings/${r.json.data._id}`, c.adminT, { settings: { allowParents: false } });
      assert.equal(off.json.data.settings.allowParents, false);
      assert.equal((await api('GET', `/live/meetings/${r.json.data._id}`, c.pAT)).status, 404, 'parent hidden once disabled');
    }
    if (type === 'recitation_group') {
      const on = await mk(type, { ...extra, settings: { allowParents: true } });
      assert.equal(on.json.data.settings.allowParents, true, 'explicit choice wins on create');
      assert.equal((await api('GET', `/live/meetings/${on.json.data._id}`, c.pAT)).status, 200);
    }
  }
  // الإعداد الصريح لا يمسح افتراضيات النوع الأخرى
  const t = await mk('temporary', { invitedStudents: [String(c.sA._id)], settings: { chat: false } });
  assert.equal(t.json.data.settings.waitingRoom, true); assert.equal(t.json.data.settings.chat, false);
});

test('L13: dormant when the media server is not configured: 503 before any write, no notifications, idle jobs', async () => {
  const soon = new Date(Date.now() + 10 * 60e3).toISOString();
  // اجتماع مجدول قريب أُنشئ وهي مفعّلة، لاختبار أن التذكير لا يُرسل وهي خاملة
  const pre = await api('POST', '/live/meetings', c.tAT, { title: 'قبل الإيقاف', type: 'halaqa', halaqa: String(c.hA._id), scheduledStart: soon });
  assert.equal(pre.status, 201);
  const preId = pre.json.data._id;
  await wait(150);
  disableLive();
  try {
    const counts = async () => ({
      meetings: await LiveMeeting.countDocuments(), parts: await LiveParticipation.countDocuments(),
      events: await LiveEvent.countDocuments(), notes: await Notification.countDocuments({ type: 'live' }),
      audits: await AuditLog.countDocuments({ action: /^live\./ }),
    });
    const before = await counts();
    const doc = await LiveMeeting.findById(preId).lean();
    fake.reset();
    const tries = [
      ['POST', '/live/meetings', c.tAT, { title: 'جديد', type: 'halaqa', halaqa: String(c.hA._id), scheduledStart: soon }],
      ['PATCH', `/live/meetings/${preId}`, c.tAT, { scheduledStart: new Date(Date.now() + 3600e3).toISOString() }],
      ['POST', `/live/meetings/${preId}/start`, c.tAT],
      ['POST', `/live/sessions/${c.sessionId}/start`, c.tAT],
      ['POST', `/live/meetings/${preId}/join`, c.stuT],
      ['GET', '/live/meetings', c.stuT],
      ['GET', `/live/meetings/${preId}`, c.tAT],
      ['POST', `/live/meetings/${preId}/moderate`, c.tAT, { action: 'lock' }],
    ];
    for (const [m, p, t, b] of tries) {
      const r = await api(m, p, t, b);
      assert.equal(r.status, 503, `${m} ${p}`);
      assert.equal(r.json.code, 'LIVE_DISABLED', `${m} ${p}`);
      assert.match(r.json.message, /غير مفعّلة/);
    }
    // webhook مرفوض بلا تخزين
    assert.equal((await hook('participant_joined', `waed-${preId}`, String(c.stu._id))).status, 503);
    assert.deepEqual((await api('GET', '/live/status', c.stuT)).json.data, { enabled: false });
    assert.deepEqual(await liveJobs.reminders(), { skipped: 'disabled' });
    assert.deepEqual(await liveJobs.housekeeping(), { skipped: 'disabled' });
    const { JOBS } = require('../../utils/scheduler');
    for (const name of ['live-events', 'live-reminders']) assert.equal(await JOBS.find((j) => j.name === name).run(), null, `${name} idle`);
    await wait(150);
    assert.deepEqual(await counts(), before, 'no writes and no notifications while dormant');
    assert.deepEqual(await LiveMeeting.findById(preId).lean(), doc, 'existing meeting untouched');
    assert.equal(fake.calls.length, 0, 'media server never called');
    // التنظيف متاح وهي خاملة، بلا إشعار
    assert.equal((await api('POST', `/live/meetings/${preId}/cancel`, c.tAT)).status, 200);
    await wait(150);
    assert.equal(await Notification.countDocuments({ type: 'live', key: new RegExp(`^live:${preId}:cancel`) }), 0);
  } finally { enableLive(); }
  assert.deepEqual((await api('GET', '/live/status', c.stuT)).json.data, { enabled: true });
  assert.equal((await api('GET', '/live/meetings', c.stuT)).status, 200, 'enabled again: works as before');
});

test('L14: trial mode: hidden from everyone outside the list, no notifications to them, open to all only explicitly', async () => {
  const status = async (t) => (await api('GET', '/live/status', t)).json.data.enabled;
  const tokens = [c.adminT, c.supAT, c.tAT, c.tBT, c.pAT, c.stuT, c.stuBT];
  delete process.env.LIVE_AUDIENCE;
  try {
    // المفاتيح وحدها (نسيان الإعداد)، أو قيمة غير معروفة = لا أحد
    for (const audience of [undefined, 'trial', 'true']) {
      if (audience) process.env.LIVE_AUDIENCE = audience;
      for (const t of tokens) assert.equal(await status(t), false);
    }
    delete process.env.LIVE_AUDIENCE;
    const soon = new Date(Date.now() + 10 * 60e3).toISOString();
    const body = { title: 'تجربة البث', type: 'halaqa', halaqa: String(c.hA._id), scheduledStart: soon, settings: { allowParents: true } };
    const count = await LiveMeeting.countDocuments();
    const denied = await api('POST', '/live/meetings', c.tAT, body);
    assert.equal(denied.status, 503); assert.equal(denied.json.code, 'LIVE_DISABLED');
    assert.equal(await LiveMeeting.countDocuments(), count);

    // المعلم بالهاتف (مع مسافات) والطالب بالمعرف، ورقم غير موجود
    process.env.LIVE_TRIAL_USERS = ` 01100000902 , ${c.stu._id},01999999999,`;
    assert.deepEqual([await status(c.tAT), await status(c.stuT)], [true, true]);
    for (const t of [c.adminT, c.supAT, c.tBT, c.pAT, c.stuBT]) assert.equal(await status(t), false);
    assert.equal((await api('GET', '/live/meetings', c.pAT)).status, 503);

    const made = await api('POST', '/live/meetings', c.tAT, body);
    assert.equal(made.status, 201, JSON.stringify(made.json));
    const id = made.json.data._id; const room = `waed-${id}`;
    await liveJobs.reminders();
    assert.equal((await api('POST', `/live/meetings/${id}/start`, c.tAT)).status, 200);
    await wait(200);
    // المشرف وولي الأمر مدعوان في الوضع العام؛ هنا الطالب المسجل فقط (دعوة وتذكير وبدء)
    const notes = await Notification.find({ key: new RegExp(`^live:${id}:`) }).lean();
    assert.deepEqual([...new Set(notes.map((n) => String(n.user)))], [String(c.stu._id)]);
    assert.deepEqual([...new Set(notes.map((n) => n.key.split(':')[2]))].sort(), ['invite', 'reminder', 'started']);

    // الدخول للمسجل فقط
    assert.ok((await api('POST', `/live/meetings/${id}/join`, c.stuT)).json.data.token);
    for (const t of [c.pAT, c.supAT, c.adminT]) assert.equal((await api('POST', `/live/meetings/${id}/join`, t)).status, 503);
    // قائمة المدعوين لا تعرض من هم خارج التجربة
    assert.equal((await api('GET', '/live/invitees', c.tAT)).json.data.length, 0);
    // حساب أُخرج من القائمة يُطرد عند الانضمام بتوكن سابق
    process.env.LIVE_TRIAL_USERS = '01100000902,01999999999';
    fake.reset();
    await hook('participant_joined', room, String(c.stu._id)); await settle();
    assert.deepEqual(called('removeParticipant')[0]?.args, [room, String(c.stu._id)]);
    // الإدارة ترى أن رقمًا في القائمة لا يطابق حسابًا
    assert.deepEqual((await api('GET', '/live/ops', c.adminT)).json.data.audience, { mode: 'trial', configured: 2, matched: 1 });
    assert.equal((await api('POST', `/live/meetings/${id}/end`, c.tAT)).status, 200);

    process.env.LIVE_AUDIENCE = 'all';
    for (const t of tokens) assert.equal(await status(t), true);
    assert.equal((await api('GET', '/live/ops', c.adminT)).json.data.audience.mode, 'all');
  } finally { delete process.env.LIVE_TRIAL_USERS; enableLive(); }
});

test('L15: breakout rooms: teacher-only, real participants, mic inside the room, scoped chat, and everyone returns', async () => {
  const soon = new Date(Date.now() + 3600e3).toISOString();
  const id = (await api('POST', '/live/meetings', c.tAT, { title: 'حلقة بغرف', type: 'halaqa', halaqa: String(c.hA._id), scheduledStart: soon })).json.data._id;
  await api('POST', `/live/meetings/${id}/start`, c.tAT);
  for (const t of [c.tAT, c.stuT, c.pAT, c.supAT]) assert.equal((await api('POST', `/live/meetings/${id}/join`, t)).status, 200);
  const mod = (body, t = c.tAT) => api('POST', `/live/meetings/${id}/moderate`, t, body);
  const state = async (t) => (await api('GET', `/live/meetings/${id}/state`, t)).json.data;
  const say = (t, text) => api('POST', `/live/meetings/${id}/chat`, t, { text });
  const stu = String(c.stu._id); const pA = String(c.pA._id); const tA = String(c.tA._id);

  assert.deepEqual((await state(c.stuT)).breakouts, []);
  assert.equal((await mod({ action: 'breakout_open', rooms: [{ members: [stu] }] }, c.stuT)).status, 403);
  assert.equal((await mod({ action: 'breakout_open', rooms: [] })).status, 400);
  assert.equal((await mod({ action: 'breakout_open', rooms: Array(21).fill({}) })).status, 400);
  assert.equal((await mod({ action: 'breakout_add' })).status, 409);
  fake.reset();
  // الطالب المكرر في غرفة واحدة فقط، ومن لم يدخل الاجتماع والمدير لا يُوزعان
  const opened = await mod({ action: 'breakout_open', rooms: [{ name: 'التجويد', members: [stu, String(c.stuB._id), tA] }, { members: [pA, stu] }] });
  assert.equal(opened.status, 200, JSON.stringify(opened.json));
  let st = await state(c.stuT);
  assert.deepEqual(st.breakouts.map((r) => [r.name, r.members.map((m) => m.user)]), [['التجويد', [stu]], ['غرفة ٢', [pA]]]);
  assert.equal(st.me.room, st.breakouts[0].id);
  const [one, two] = st.breakouts.map((r) => r.id);
  // يتكلم داخل غرفته رغم أن الاجتماع «التحدث بإذن»
  assert.ok(st.me.sources.includes('microphone'));
  assert.ok(called('setPermissions').some((x) => x.args[1] === stu && x.args[2].sources.includes('microphone')));
  assert.equal((await mod({ action: 'breakout_open', rooms: [{}] })).status, 409, 'already open');

  // الدردشة: أهل الغرفة والمديرون فقط
  fake.reset();
  await say(c.stuT, 'سر الغرفة');
  const sent = called('sendData').find((x) => x.args[2]?.topic === 'chat').args[2].to;
  assert.ok(sent.includes(stu) && sent.includes(tA) && !sent.includes(pA));
  await say(c.tAT, 'رسالة للكل');
  const texts = async (t) => (await state(t)).chat.map((m) => m.text);
  assert.deepEqual(await texts(c.pAT), ['رسالة للكل']);
  assert.deepEqual(await texts(c.tAT), ['سر الغرفة', 'رسالة للكل']);
  assert.ok(!(await state(c.tAT)).chat.some((m) => 'to' in m));

  // المعلم يدخل غرفة، وينقل الطالب، ولا ينقل مديرًا آخر
  assert.equal((await mod({ action: 'breakout_move', target: tA, room: two })).status, 200);
  assert.equal((await state(c.tAT)).me.room, two);
  assert.equal((await mod({ action: 'breakout_move', target: String(c.supA._id), room: one })).status, 403);
  assert.equal((await mod({ action: 'breakout_move', target: stu, room: '0123456789abcdef01234567' })).status, 404);
  assert.equal((await mod({ action: 'breakout_move', target: stu, room: two })).status, 200);
  st = await state(c.stuT);
  assert.deepEqual(st.breakouts.map((r) => r.members.map((m) => m.user)), [[], [pA, tA, stu]]);
  // نقلتان في نفس اللحظة: لا تضيع واحدة
  await Promise.all([mod({ action: 'breakout_move', target: stu, room: one }), mod({ action: 'breakout_move', target: pA, room: one }, c.supAT)]);
  assert.deepEqual((await state(c.tAT)).breakouts[0].members.map((m) => m.user).sort(), [stu, pA].sort());

  assert.equal((await mod({ action: 'breakout_announce', enabled: true })).status, 200);
  assert.equal((await state(c.stuT)).announcer, tA);
  assert.equal((await mod({ action: 'breakout_rename', room: two, name: 'المراجعة' })).status, 200);
  assert.equal((await mod({ action: 'breakout_add' })).status, 200);
  assert.deepEqual((await state(c.stuT)).breakouts.map((r) => r.name), ['التجويد', 'المراجعة', 'غرفة ٣']);
  // حذف غرفة: أهلها يرجعون للرئيسية ويعود وضع التحدث بإذن
  assert.equal((await mod({ action: 'breakout_delete', room: one })).status, 200);
  st = await state(c.stuT);
  assert.equal(st.me.room, null);
  assert.ok(!st.me.sources.includes('microphone'));
  await mod({ action: 'breakout_move', target: stu, room: two });
  fake.reset();
  assert.equal((await mod({ action: 'breakout_close' })).status, 200);
  st = await state(c.stuT);
  assert.deepEqual([st.breakouts, st.announcer, st.me.room], [[], null, null]);
  assert.ok(called('setPermissions').some((x) => x.args[1] === stu && !x.args[2].sources.includes('microphone')));
  assert.ok(!(await texts(c.pAT)).includes('سر الغرفة'), 'room messages stay in the room after closing');
  assert.ok(await AuditLog.exists({ action: 'live.breakout_open' }));
  // من أُزيل من الاجتماع يختفي من غرفته
  await mod({ action: 'breakout_open', rooms: [{ members: [pA] }] });
  await mod({ action: 'remove', target: pA });
  assert.deepEqual((await state(c.tAT)).breakouts[0].members, []);
  await api('POST', `/live/meetings/${id}/end`, c.tAT);
});
