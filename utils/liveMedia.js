// طبقة الوسائط لـ WAED Live: كل التعامل مع خادم LiveKit (SFU مفتوح المصدر Apache-2.0) يمر من هنا.
// - التوكنات تُصدر من الخادم فقط، قصيرة العمر، وبصلاحيات محسوبة من الدور وحالة الغرفة (لا roomAdmin لأي عميل).
// - أي فشل في خادم الوسائط يرمي خطأ 503 واضحًا ولا يغير حالة WAED.
// - الاختبارات تستبدل الـ driver بنسخة وهمية (setDriver)؛ التشغيل الحقيقي عبر livekit-server-sdk.
const AppError = require('./appError');

const TIMEOUT_MS = 8000;
const SOURCES = ['camera', 'microphone', 'screen_share', 'screen_share_audio'];

const config = () => ({
  url: process.env.LIVEKIT_URL || '', // عنوان API الداخلي (مثل http://127.0.0.1:7880)
  publicUrl: process.env.LIVEKIT_PUBLIC_URL || process.env.LIVEKIT_URL || '', // عنوان العملاء (wss://live.example)
  key: process.env.LIVEKIT_API_KEY || '',
  secret: process.env.LIVEKIT_API_SECRET || '',
  ttl: Math.min(Math.max(Number(process.env.LIVE_TOKEN_TTL_SECONDS) || 120, 30), 600),
});
const configured = () => { const c = config(); return Boolean(c.url && c.key && c.secret); };

const unavailable = (detail) => {
  const error = new AppError('خدمة البث المباشر غير متاحة حاليًا. حاول بعد قليل، وباقي خدمات واعد تعمل بشكل طبيعي.', 503);
  error.detail = detail;
  return error;
};

const withTimeout = (promise) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('media timeout')), TIMEOUT_MS)),
]);

// ===== driver حقيقي =====
function realDriver() {
  const sdk = require('livekit-server-sdk');
  const c = config();
  const svc = new sdk.RoomServiceClient(c.url, c.key, c.secret);
  const sourceEnum = { camera: sdk.TrackSource.CAMERA, microphone: sdk.TrackSource.MICROPHONE, screen_share: sdk.TrackSource.SCREEN_SHARE, screen_share_audio: sdk.TrackSource.SCREEN_SHARE_AUDIO };
  return {
    async token({ room, identity, name, metadata, sources, canPublishData, ttl }) {
      const at = new sdk.AccessToken(c.key, c.secret, { identity, name, metadata, ttl });
      at.addGrant({
        roomJoin: true, room, canSubscribe: true,
        canPublish: sources.length > 0, canPublishSources: sources.map((s) => sourceEnum[s]),
        canPublishData, canUpdateOwnMetadata: false, roomAdmin: false, roomRecord: false, roomCreate: false, roomList: false,
      });
      return at.toJwt();
    },
    createRoom: (name, { maxParticipants }) => svc.createRoom({ name, emptyTimeout: 10 * 60, departureTimeout: 60, maxParticipants }),
    deleteRoom: (name) => svc.deleteRoom(name),
    listRooms: (names) => svc.listRooms(names),
    listParticipants: (room) => svc.listParticipants(room),
    removeParticipant: (room, identity) => svc.removeParticipant(room, identity),
    async mute(room, identity, source) {
      const p = await svc.getParticipant(room, identity);
      const want = sourceEnum[source];
      const tracks = (p.tracks || []).filter((t) => t.source === want && !t.muted);
      await Promise.all(tracks.map((t) => svc.mutePublishedTrack(room, identity, t.sid, true)));
      return tracks.length;
    },
    setPermissions: (room, identity, { sources, canPublishData }) => svc.updateParticipant(room, identity, {
      permission: { canSubscribe: true, canPublish: sources.length > 0, canPublishSources: sources.map((s) => sourceEnum[s]), canPublishData, canUpdateMetadata: false },
    }),
    sendData: (room, payload, { topic, to } = {}) => svc.sendData(room, new TextEncoder().encode(JSON.stringify(payload)), sdk.DataPacket_Kind.RELIABLE, { topic, destinationIdentities: to }),
    receiveWebhook: (body, auth) => new sdk.WebhookReceiver(c.key, c.secret).receive(body, auth),
  };
}

let driver = null;
const setDriver = (d) => { driver = d; };
const get = () => {
  if (driver) return driver;
  if (!configured()) throw unavailable('not configured');
  driver = realDriver();
  return driver;
};

// نداء محمي: مهلة + تحويل أي فشل إلى 503 (لا تُسجل حالة مختلقة)
async function call(fn, ...args) {
  let d;
  try { d = get(); } catch (e) { throw e.statusCode ? e : unavailable(e.message); }
  try { return await withTimeout(d[fn](...args)); } catch (e) {
    if (e.statusCode && e.statusCode < 500) throw e;
    throw unavailable(`${fn}: ${e.message}`);
  }
}
// نداء «أفضل جهد» لا يمنع العملية (مثل كتم مشارك غادر بالفعل)
async function tryCall(fn, ...args) {
  try { return await call(fn, ...args); } catch { return null; }
}

// المصدر الوحيد لحالة «WAED Live مفعّل»: خادم الوسائط مهيأ في البيئة (LIVEKIT_URL/KEY/SECRET).
// بدونه تبقى الميزة خاملة بالكامل (لا كتابة، لا إشعارات، لا مهام). الـdriver الوهمي في الاختبارات لا يفعّلها وحده.
const enabled = () => configured();
// ===== وضع التجربة =====
// الخادم المهيأ وحده لا يُظهر الميزة لأحد: الافتراضي تجربة لحسابات LIVE_TRIAL_USERS فقط (أرقام هواتف الدخول أو معرفات الحسابات، بفواصل).
// الفتح للجميع قرار صريح: LIVE_AUDIENCE=all. أي قيمة أخرى أو قائمة فارغة = لا أحد خارج القائمة (نسيان الإعداد لا يفتح الميزة).
const isPublic = () => (process.env.LIVE_AUDIENCE || '').trim().toLowerCase() === 'all';
const trialUsers = () => [...new Set((process.env.LIVE_TRIAL_USERS || '').split(',').map((s) => s.trim()).filter(Boolean))];
const isAccountId = (s) => /^[a-f0-9]{24}$/i.test(s);
// شرط على مجموعة المستخدمين: من تشملهم الميزة الآن
function audienceFilter() {
  if (isPublic()) return {};
  const list = trialUsers();
  return { $or: [{ phone: { $in: list } }, { _id: { $in: list.filter(isAccountId) } }] };
}
function enabledFor(user) {
  if (!enabled() || !user) return false;
  if (isPublic()) return true;
  const id = String(user._id).toLowerCase();
  return trialUsers().some((x) => x === user.phone || x.toLowerCase() === id);
}
const DISABLED_MESSAGE = 'خدمة البث المباشر (WAED Live) غير مفعّلة حاليًا على المنصة.';
function assertEnabled(user) {
  if (!enabledFor(user)) throw new AppError(DISABLED_MESSAGE, 503, 'LIVE_DISABLED');
}

module.exports = { config, configured, call, tryCall, setDriver, SOURCES, unavailable, enabled, enabledFor, isPublic, trialUsers, audienceFilter, assertEnabled, DISABLED_MESSAGE };
