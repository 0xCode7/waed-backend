// WAED Live (Phase 08): الاجتماعات والجلسات المباشرة. الخادم هو حد الصلاحيات الوحيد:
// - التوكن يُصدر هنا فقط، قصير العمر، بمصادر نشر محسوبة من الدور وحالة الغرفة؛ لا يحصل أي عميل على roomAdmin أو نشر بيانات.
// - كل إدارة الغرفة (كتم، طرد، قفل، دور التسميع...) عبر هذا الـAPI ← خادم الوسائط ← سجل التدقيق.
// - الدردشة عبر الخادم فقط (لا رسائل خاصة)، في الذاكرة أثناء الاجتماع وتُحذف بانتهائه، ولا تُحفظ في قاعدة البيانات.
// - لا يُفعَّل ميكروفون أو كاميرا أحد عن بُعد أبدًا: الخادم يمنح الإذن أو يكتم فقط.
const mongoose = require('mongoose');
const { LiveMeeting, LiveParticipation, LiveEvent, MEETING_TYPES } = require('../models/liveMeetingModel');
const User = require('../models/userModel');
const Student = require('../models/studentModel');
const Halaqa = require('../models/halaqaModel');
const HalaqaReport = require('../models/halaqaReportModel');
const FollowUp = require('../models/studentFollowUpModel');
const catchAsync = require('../utils/catchAsync');
const AppError = require('../utils/appError');
const audit = require('../utils/audit');
const { notify } = require('../utils/notify');
const { pageParams } = require('../utils/paginate');
const { today, addDays, dayOf, assertDay } = require('../utils/dates');
const { dateAtLocalTime } = require('../utils/dailyEvaluation');
const media = require('../utils/liveMedia');
const events = require('../utils/liveEvents');
const onlineHalaqas = require('../utils/onlineHalaqas');
const { monthUsage } = require('../utils/liveUsage');
const { enrolledStudentIds } = require('../utils/enrollment');
const { STAFF, profileOf, relation, visibleFilter, assertCanCreate, recipientsOf, observersOf, idStr, has } = require('../utils/liveAccess');

const NOT_FOUND = 'الاجتماع غير موجود';
const isRemoved = (meeting, uid) => (meeting.state?.removed || []).some((r) => String(r.user) === String(uid));
const isId = (v) => typeof v === 'string' && mongoose.isValidObjectId(v) && /^[a-f0-9]{24}$/i.test(v);
const ids = (list, max, label) => {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > max || !list.every(isId)) throw new AppError(`${label} غير صحيح`, 400);
  return [...new Set(list)];
};
const text = (v, max, label, required = false) => {
  if (v === undefined || v === null || v === '') { if (required) throw new AppError(`${label} مطلوب`, 400); return undefined; }
  if (typeof v !== 'string' || v.trim().length > max) throw new AppError(`${label} غير صحيح`, 400);
  return v.trim();
};
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ===== حدود معدل بسيطة في الذاكرة (عملية واحدة، مثل rateLimiter) =====
const hits = new Map();
function limit(key, max, windowMs) {
  const now = Date.now();
  const b = hits.get(key);
  if (!b || b.reset <= now) { if (hits.size > 20000) hits.clear(); hits.set(key, { n: 1, reset: now + windowMs }); return; }
  b.n += 1;
  if (b.n > max) throw new AppError('طلبات كثيرة. انتظر لحظات ثم حاول مرة أخرى.', 429);
}

// ===== الدردشة: ذاكرة مؤقتة لكل اجتماع جارٍ =====
const CHAT_KEEP = 100;
const chats = new Map(); // meetingId -> [{id, from, name, label, text, at}]
const chatOf = (id) => chats.get(String(id)) || [];

// ===== انتظار القبول (long-poll) =====
const waiters = new Map(); // `${meeting}:${user}` -> Set(resolve)
function wake(meetingId, userId) {
  const prefix = `${meetingId}:`;
  for (const [key, set] of waiters) {
    if (key.startsWith(prefix) && (!userId || key === `${meetingId}:${userId}`)) { set.forEach((fn) => fn()); waiters.delete(key); }
  }
}

// ===== حالة التفعيل =====
// GET /api/live/status — للواجهة: إظهار الميزة أو إخفاؤها بالكامل
exports.status = (req, res) => res.json({ success: true, data: { enabled: media.enabledFor(req.user) } });
// يسبق أي قراءة أو كتابة: الميزة خاملة حتى تهيئة خادم الوسائط، وفي وضع التجربة لمن هم خارج القائمة (503 واضح قبل أي كتابة)
exports.requireEnabled = (req, res, next) => {
  try { media.assertEnabled(req.user); next(); } catch (e) { next(e); }
};

// ===== تحميل وصلاحيات =====
async function load(req, id, { need = 'view' } = {}) {
  if (!isId(id)) throw new AppError(NOT_FOUND, 404);
  const meeting = await LiveMeeting.findById(id);
  if (!meeting) throw new AppError(NOT_FOUND, 404);
  const profile = req.liveProfile || (req.liveProfile = await profileOf(req.user));
  const rel = relation(req.user, meeting, profile);
  if (!rel.view) throw new AppError(NOT_FOUND, 404); // لا نكشف وجود اجتماع خارج النطاق
  if (need === 'moderate' && !rel.moderator) throw new AppError('هذا الإجراء لمدير الاجتماع فقط', 403);
  return { meeting, rel, profile };
}

// ===== الغرف داخل الاجتماع =====
const MAX_ROOMS = 20;
const roomOf = (st, uid) => (st?.breakouts || []).find((r) => has(r.members, uid)) || null;
const roomName = (v, i) => text(v, 40, 'اسم الغرفة') || `غرفة ${new Intl.NumberFormat('ar-EG').format(i + 1)}`;

// تعديل ذري لقائمة الغرف: change(rooms) تعدّل نسخة منها، ولو سبقنا مدير آخر نعيد على أحدث حالة
async function mutateRooms(meeting, change, set = {}) {
  let current = meeting;
  for (let i = 0; i < 6 && current?.status === 'live'; i += 1) {
    const rooms = (current.state?.breakouts || []).map((r) => ({ _id: r._id, name: r.name, members: r.members.map(String) }));
    const breakouts = change(rooms) || rooms;
    const next = await LiveMeeting.findOneAndUpdate(
      { _id: current._id, status: 'live', 'state.version': current.state?.version || 0 },
      { $set: { 'state.breakouts': breakouts, ...set }, $inc: { 'state.version': 1 } },
      { returnDocument: 'after', runValidators: true },
    );
    if (next) return next;
    current = await LiveMeeting.findById(current._id);
  }
  throw new AppError(current?.status === 'live' ? 'تغيرت الغرف الآن من مدير آخر. حاول مرة أخرى.' : 'الاجتماع ليس جاريًا الآن', 409);
}

// من يرى رسالة الدردشة أثناء الغرف: أهل غرفته والمديرون. رسالة المدير من الغرفة الرئيسية للكل (null)
async function chatAudience(meeting, uid, moderator) {
  const rooms = meeting.state?.breakouts || [];
  if (!rooms.length) return null;
  const mine = roomOf(meeting.state, uid);
  if (!mine && moderator) return null;
  const all = await LiveParticipation.find({ meeting: meeting._id }).select('user moderator').lean();
  return all.filter((p) => p.moderator || idStr(roomOf(meeting.state, p.user)) === idStr(mine)).map((p) => idStr(p.user));
}

// مصادر النشر المسموحة لمشارك (الخادم يقرر؛ العميل لا يملك تغييرها)
function grantsFor(meeting, { user, role, moderator }) {
  if (moderator) return [...media.SOURCES];
  const s = meeting.settings || {}; const st = meeting.state || {};
  const family = role === 'student' || role === 'parent';
  const uid = idStr(user);
  const sources = [];
  if (s.speakingMode !== 'restricted' || has(st.speakers, uid) || idStr(st.currentReciter) === uid || roomOf(st, uid)) sources.push('microphone'); // داخل غرفته يتكلم مع زملائه بلا إذن
  const blocked = has(st.videoBlocked, uid);
  if (!blocked && (!family || s.studentVideo)) sources.push('camera');
  if (!blocked && (!family || s.studentScreenShare)) sources.push('screen_share', 'screen_share_audio');
  return sources;
}

// تطبيق الصلاحيات المحدثة على المتصلين (أفضل جهد؛ غير المتصل يأخذها في توكنه التالي)
async function applyPermissions(meeting, userIds) {
  if (meeting.status !== 'live') return;
  const filter = { meeting: meeting._id };
  if (userIds) filter.user = { $in: userIds };
  else filter.intervals = { $elemMatch: { leftAt: null } };
  const list = await LiveParticipation.find(filter).select('user role moderator').lean();
  await Promise.all(list.map((p) => media.tryCall('setPermissions', meeting.roomName, idStr(p.user), { sources: grantsFor(meeting, p), canPublishData: false })));
}

const broadcast = (meeting, kind = 'state', extra = {}) => media.tryCall('sendData', meeting.roomName, { t: kind, v: meeting.state?.version || 0, ...extra }, { topic: 'waed-state' });

// تحديث ذري للحالة مع زيادة رقم النسخة
async function mutate(meeting, update, { requireLive = true } = {}) {
  const filter = { _id: meeting._id };
  if (requireLive) filter.status = 'live';
  update.$inc = { ...(update.$inc || {}), 'state.version': 1 };
  const next = await LiveMeeting.findOneAndUpdate(filter, update, { returnDocument: 'after', runValidators: true });
  if (!next) throw new AppError('الاجتماع ليس جاريًا الآن', 409);
  return next;
}

// ===== العرض =====
const label = (u) => (u ? { _id: u._id, name: u.name } : null);
function view(m, rel, { detail = false } = {}) {
  const out = {
    _id: m._id, title: m.title, description: m.description, type: m.type, status: m.status,
    scheduledStart: m.scheduledStart, durationMin: m.durationMin, timezone: m.timezone, expiresAt: m.expiresAt, series: m.series,
    host: label(m.host), halaqa: m.halaqa?.name ? label(m.halaqa) : m.halaqa || null, session: m.session || null,
    settings: m.settings, startedAt: m.startedAt, endedAt: m.endedAt, endReason: m.endReason,
    invitedCount: (m.invitedUsers?.length || 0) + (m.invitedStudents?.length || 0), audienceRoles: m.audienceRoles,
    attendanceReviewedAt: m.attendanceReviewedAt,
    me: { canJoin: rel.join, moderator: rel.moderator, host: rel.host, label: rel.label },
  };
  if (detail && rel.moderator) {
    out.cohosts = (m.cohosts || []).map(label);
    out.invitedUsers = (m.invitedUsers || []).map(label);
    out.invitedStudents = (m.invitedStudents || []).map((s) => (s?.fullName ? { _id: s._id, fullName: s.fullName } : s));
  }
  return out;
}
const populateMeeting = (q) => q.populate('host', 'name').populate('halaqa', 'name');

// GET /api/live/meetings?tab=upcoming|live|history&q=&type=&halaqa=&page=&day=YYYY-MM-DD&days=1 (days: عدد المواعيد لكل يوم في الأسبوعين القادمين)
exports.listMeetings = catchAsync(async (req, res) => {
  const profile = await profileOf(req.user);
  const scope = visibleFilter(req.user, profile);
  const now = Date.now();
  const grace = new Date(now - 6 * 60 * 60 * 1000);
  const tab = ['upcoming', 'live', 'history'].includes(req.query.tab) ? req.query.tab : 'upcoming';
  const parts = [scope];
  if (tab === 'live') parts.push({ status: 'live' });
  if (tab === 'upcoming') parts.push({ status: 'scheduled', scheduledStart: { $gte: grace } });
  if (tab === 'history') parts.push({ $or: [{ status: { $in: ['ended', 'cancelled'] } }, { status: 'scheduled', scheduledStart: { $lt: grace } }] });
  if (MEETING_TYPES.includes(req.query.type)) parts.push({ type: req.query.type });
  if (isId(req.query.halaqa)) parts.push({ halaqa: req.query.halaqa });
  if (req.query.day !== undefined) {
    const day = assertDay(req.query.day);
    parts.push({ scheduledStart: { $gte: dateAtLocalTime(day, '00:00'), $lt: dateAtLocalTime(addDays(day, 1), '00:00') } });
  }
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60) : '';
  if (q) parts.push({ title: { $regex: escape(q), $options: 'i' } });
  const filter = { $and: parts };
  const { page, limit: size, skip } = pageParams(req.query, { defaultLimit: 20, maxLimit: 50 });
  const sort = tab === 'history' ? { scheduledStart: -1, _id: -1 } : { scheduledStart: 1, _id: 1 };
  const [rows, total, liveCount] = await Promise.all([
    populateMeeting(LiveMeeting.find(filter).sort(sort).skip(skip).limit(size)),
    LiveMeeting.countDocuments(filter),
    LiveMeeting.countDocuments({ $and: [scope, { status: 'live' }] }),
  ]);
  let days;
  if (req.query.days === '1') {
    const first = today();
    const span = { scheduledStart: { $gte: dateAtLocalTime(first, '00:00'), $lt: dateAtLocalTime(addDays(first, 14), '00:00') } };
    days = {};
    for (const m of await LiveMeeting.find({ $and: [scope, { status: 'scheduled' }, span] }).select('scheduledStart').limit(1000).lean()) {
      const key = dayOf(m.scheduledStart); days[key] = (days[key] || 0) + 1;
    }
  }
  res.json({
    success: true,
    data: rows.map((m) => view(m, relation(req.user, m, profile))),
    pagination: { page, limit: size, total, pages: Math.max(1, Math.ceil(total / size)) },
    meta: { liveCount, canCreate: STAFF.includes(req.user.role), mediaConfigured: media.enabled(), ...(days ? { days } : {}) },
  });
});

// GET /api/live/meetings/:id
exports.getMeeting = catchAsync(async (req, res) => {
  const { meeting, rel } = await load(req, req.params.id);
  await meeting.populate([{ path: 'host', select: 'name' }, { path: 'halaqa', select: 'name' }, { path: 'cohosts', select: 'name' }, { path: 'invitedUsers', select: 'name' }, { path: 'invitedStudents', select: 'fullName' }]);
  res.json({ success: true, data: view(meeting, rel, { detail: true }) });
});

// ===== الإنشاء والتعديل =====
async function parseInput(req, body, { partial = false, existing = null } = {}) {
  const out = {};
  if (!partial || body.title !== undefined) out.title = text(body.title, 120, 'عنوان الاجتماع', true);
  if (out.title !== undefined && out.title.length < 3) throw new AppError('عنوان الاجتماع قصير جدًا', 400);
  if (body.description !== undefined) out.description = text(body.description, 1000, 'الوصف') || '';
  if (!partial) {
    if (!MEETING_TYPES.includes(body.type)) throw new AppError('نوع الاجتماع غير صحيح', 400);
    out.type = body.type;
  }
  if (!partial || body.scheduledStart !== undefined) {
    const at = new Date(body.scheduledStart || Date.now());
    if (Number.isNaN(at.getTime())) throw new AppError('موعد الاجتماع غير صحيح', 400);
    if (at.getTime() < Date.now() - 10 * 60 * 1000) throw new AppError('لا يمكن جدولة اجتماع في وقت مضى', 400);
    if (at.getTime() > Date.now() + 180 * 24 * 3600 * 1000) throw new AppError('الموعد بعيد جدًا (الحد ستة أشهر)', 400);
    out.scheduledStart = at;
  }
  if (body.durationMin !== undefined) {
    const d = Number(body.durationMin);
    if (!Number.isInteger(d) || d < 5 || d > 360) throw new AppError('مدة الاجتماع بين 5 و360 دقيقة', 400);
    out.durationMin = d;
  }
  if (body.settings !== undefined) {
    const s = body.settings || {}; const cur = existing?.settings || {};
    const max = s.maxParticipants === undefined ? cur.maxParticipants ?? 60 : Number(s.maxParticipants);
    if (!Number.isInteger(max) || max < 2 || max > 300) throw new AppError('الحد الأقصى للمشاركين بين 2 و300', 400);
    if (s.speakingMode !== undefined && !['open', 'restricted'].includes(s.speakingMode)) throw new AppError('وضع التحدث غير صحيح', 400);
    // القيم غير المرسلة تبقى كما هي (تعديل) أو تأخذ افتراضي النوع (إنشاء) — لا نكتب undefined فوق الافتراضي
    const pick = (key, value) => (value === undefined ? cur[key] : value);
    const settings = {
      waitingRoom: pick('waitingRoom', s.waitingRoom === undefined ? undefined : s.waitingRoom === true),
      allowParents: pick('allowParents', s.allowParents === undefined ? undefined : s.allowParents === true),
      studentVideo: pick('studentVideo', s.studentVideo === undefined ? undefined : s.studentVideo === true),
      studentScreenShare: pick('studentScreenShare', s.studentScreenShare === undefined ? undefined : s.studentScreenShare === true),
      chat: pick('chat', s.chat === undefined ? undefined : s.chat === true),
      speakingMode: pick('speakingMode', s.speakingMode), maxParticipants: max,
    };
    out.settings = Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== undefined));
  }
  const type = out.type || existing?.type;
  if (!partial || body.halaqa !== undefined) out.halaqa = body.halaqa ? (isId(body.halaqa) ? body.halaqa : (() => { throw new AppError('الحلقة غير صحيحة', 400); })()) : null;
  if (!partial || body.invitedStudents !== undefined) out.invitedStudents = ids(body.invitedStudents, 60, 'قائمة الطلاب');
  if (!partial || body.invitedUsers !== undefined) {
    out.invitedUsers = ids(body.invitedUsers, 100, 'قائمة المدعوين');
    // المدعوون الصريحون من الطاقم فقط ← لا قناة مباشرة لبالغ مع طفل خارج إطار الحلقة
    if (out.invitedUsers.length) {
      const n = await User.countDocuments({ _id: { $in: out.invitedUsers }, active: true, role: { $in: STAFF } });
      if (n !== out.invitedUsers.length) throw new AppError('المدعوون يجب أن يكونوا من الطاقم النشط', 400);
    }
  }
  if (!partial || body.cohosts !== undefined) {
    out.cohosts = ids(body.cohosts, 10, 'المشرفون المساعدون');
    if (out.cohosts.length) {
      const n = await User.countDocuments({ _id: { $in: out.cohosts }, active: true, role: { $in: STAFF } });
      if (n !== out.cohosts.length) throw new AppError('المساعد يجب أن يكون من الطاقم النشط', 400);
    }
  }
  if (!partial || body.audienceRoles !== undefined) {
    const roles = Array.isArray(body.audienceRoles) ? [...new Set(body.audienceRoles)] : [];
    if (!roles.every((r) => STAFF.includes(r))) throw new AppError('الأدوار المدعوة غير صحيحة', 400);
    out.audienceRoles = type === 'staff' ? roles : [];
  }
  return out;
}

const defaultSettings = (type) => ({
  waitingRoom: type === 'temporary', allowParents: ['halaqa', 'recitation_individual'].includes(type), studentVideo: false, studentScreenShare: false,
  chat: true, speakingMode: type === 'halaqa' || type === 'recitation_group' ? 'restricted' : 'open', maxParticipants: 60,
});

// وضع التجربة: لا إشعار لمن لا تظهر له الميزة
async function inAudience(users) {
  if (!users.length || media.isPublic()) return users;
  return (await User.find({ _id: { $in: users }, ...media.audienceFilter() }).select('_id').lean()).map((u) => idStr(u));
}
const whenText = (meeting) => new Intl.DateTimeFormat('ar-EG', { timeZone: meeting.timezone || 'Africa/Cairo', dateStyle: 'medium', timeStyle: 'short' }).format(meeting.scheduledStart);

// المدعوون يصلهم الإشعار بصيغة الدعوة، والإدارة ومشرف الحلقة بصيغة المتابعة (إشعار واحد لكل شخص، ولا يصل لمن قام بالفعل نفسه)
async function sendInvites(meeting, actor, kind) {
  if (!media.enabled()) return 0; // الميزة خاملة: لا دعوات ولا تذكير ولا إشعارات تغيير/بدء
  const skipActor = (id) => id !== idStr(actor);
  const users = await inAudience((await recipientsOf(meeting)).filter(skipActor));
  const when = whenText(meeting);
  const by = actor?.name ? ` — بواسطة ${actor.name}` : '';
  const T = {
    invite: ['دعوة إلى اجتماع مباشر', `${meeting.title} — ${when}`],
    change: ['تغيير موعد اجتماع', `${meeting.title} — الموعد الجديد: ${when}`],
    cancel: ['إلغاء اجتماع', `أُلغي: ${meeting.title}`],
    started: ['بدأ الاجتماع المباشر الآن', meeting.title],
    reminder: ['اجتماع يبدأ قريبًا', `${meeting.title} — ${when}`],
  }[kind];
  const W = {
    invite: ['اجتماع مباشر جديد', `${meeting.title} — ${when}${by}`],
    change: ['تغيير موعد اجتماع', `${meeting.title} — الموعد الجديد: ${when}${by}`],
    cancel: ['إلغاء اجتماع', `أُلغي: ${meeting.title} — ${when}${by}`],
    started: ['بدأ بث مباشر', `${meeting.title}${by}`],
  }[kind]; // التذكير للمدعوين فقط
  const watchers = W ? await inAudience((await observersOf(meeting)).filter((id) => skipActor(id) && !users.includes(id))) : [];
  const stamp = kind === 'change' || kind === 'reminder' ? meeting.scheduledStart.getTime() : kind === 'started' ? meeting.startedAt?.getTime() : '';
  const entry = ([title, body]) => (user) => ({ user, type: 'live', key: `live:${meeting._id}:${kind}:${stamp}`, title, body, link: `/dashboard/live/${meeting._id}` });
  const entries = [...users.map(entry(T)), ...watchers.map(entry(W || T))];
  return entries.length ? notify(entries) : 0;
}

const END_TEXT = { host: '', empty: ' (خرج الجميع)', expired: ' (تجاوز موعده)', stale: ' (بلا نشاط)', media: ' (توقف خادم البث)' };
// kind: ended = ملخص بعد الانتهاء، late = مر الموعد بعشر دقائق ولم يبدأ (يصل للمضيف أيضًا)
async function notifyObservers(meeting, kind, actor = null) {
  if (!media.enabled()) return 0;
  const ids = new Set(await observersOf(meeting));
  let title; let body; let stamp;
  if (kind === 'ended') {
    const attended = await LiveParticipation.countDocuments({ meeting: meeting._id, moderator: { $ne: true } });
    const minutes = Math.max(1, Math.round((meeting.endedAt - (meeting.startedAt || meeting.scheduledStart)) / 60000));
    title = 'انتهى البث المباشر';
    body = `${meeting.title} — المدة ${minutes} دقيقة، ودخل ${attended} من المدعوين${END_TEXT[meeting.endReason] || ''}`;
    stamp = '';
  } else {
    ids.add(idStr(meeting.host));
    title = 'اجتماع لم يبدأ في موعده';
    body = `${meeting.title} — كان موعده ${whenText(meeting)}`;
    stamp = meeting.scheduledStart.getTime();
  }
  const users = await inAudience([...ids].filter((id) => id && id !== idStr(actor)));
  return users.length ? notify(users.map((user) => ({ user, type: 'live', key: `live:${meeting._id}:${kind}:${stamp}`, title, body, link: `/dashboard/live/${meeting._id}` }))) : 0;
}

// POST /api/live/meetings { title, type, scheduledStart, durationMin, halaqa, invitedStudents, invitedUsers, cohosts, audienceRoles, settings, repeatWeeks }
exports.createMeeting = catchAsync(async (req, res) => {
  const profile = await profileOf(req.user);
  const input = await parseInput(req, req.body || {});
  const students = await assertCanCreate(req.user, profile, input);
  if (!input.halaqa && students.length) {
    const hs = [...new Set(students.map((s) => idStr(s.halaqa)).filter(Boolean))];
    if (hs.length === 1) input.halaqa = hs[0];
  }
  if (input.type === 'staff' && !input.invitedUsers.length && !input.audienceRoles.length) throw new AppError('اختر المدعوين أو أدوار الطاقم', 400);
  if (input.type === 'temporary' && !input.invitedUsers.length && !input.invitedStudents.length) throw new AppError('اختر المدعوين للاجتماع المؤقت', 400);
  const repeat = req.body?.repeatWeeks === undefined ? 1 : Number(req.body.repeatWeeks);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 12) throw new AppError('عدد التكرارات الأسبوعية بين 1 و12', 400);
  const series = repeat > 1 ? new mongoose.Types.ObjectId() : undefined;
  const base = {
    ...input, settings: { ...defaultSettings(input.type), ...(input.settings || {}) },
    durationMin: input.durationMin || 60, host: req.user._id, createdBy: req.user._id, series,
  };
  const docs = Array.from({ length: repeat }, (_, i) => {
    const _id = new mongoose.Types.ObjectId();
    const start = new Date(base.scheduledStart.getTime() + i * 7 * 24 * 3600 * 1000);
    const expiresAt = base.type === 'temporary' ? new Date(start.getTime() + (base.durationMin + 24 * 60) * 60 * 1000) : undefined;
    return { ...base, _id, roomName: `waed-${_id}`, scheduledStart: start, expiresAt };
  });
  const created = await LiveMeeting.insertMany(docs);
  await audit.record(req.user, { action: 'live.create', entity: { type: 'live_meeting', id: created[0]._id, label: created[0].title }, summary: `إنشاء اجتماع مباشر (${created[0].type})${repeat > 1 ? ` بتكرار ${repeat} أسابيع` : ''}`, meta: { type: created[0].type, repeat } });
  sendInvites(created[0], req.user, 'invite').catch(() => {});
  const rel = relation(req.user, created[0], profile);
  res.status(201).json({ success: true, message: 'تم إنشاء الاجتماع', data: view(created[0], rel), meta: { count: created.length } });
});

// PATCH /api/live/meetings/:id — مجدول فقط (تعديل/إعادة جدولة)
exports.updateMeeting = catchAsync(async (req, res) => {
  const { meeting, profile } = await load(req, req.params.id, { need: 'moderate' });
  if (meeting.status !== 'scheduled') throw new AppError('لا يمكن تعديل اجتماع بدأ أو انتهى', 409);
  const input = await parseInput(req, req.body || {}, { partial: true, existing: meeting });
  const merged = { type: meeting.type, halaqa: input.halaqa === undefined ? meeting.halaqa : input.halaqa, invitedStudents: input.invitedStudents ?? meeting.invitedStudents.map(String) };
  if (input.halaqa !== undefined || input.invitedStudents !== undefined) await assertCanCreate(req.user, profile, merged);
  const before = meeting.toObject();
  Object.assign(meeting, input);
  if (meeting.type === 'temporary' && input.scheduledStart) meeting.expiresAt = new Date(meeting.scheduledStart.getTime() + (meeting.durationMin + 24 * 60) * 60 * 1000);
  if (input.scheduledStart) meeting.reminderSentAt = undefined;
  await meeting.save();
  const changes = audit.diff(before, meeting.toObject(), ['title', 'scheduledStart', 'durationMin', 'settings', 'invitedUsers', 'invitedStudents', 'cohosts', 'halaqa']);
  await audit.record(req.user, { action: 'live.update', entity: { type: 'live_meeting', id: meeting._id, label: meeting.title }, summary: 'تعديل اجتماع مباشر', changes });
  if (input.scheduledStart && before.scheduledStart.getTime() !== meeting.scheduledStart.getTime()) sendInvites(meeting, req.user, 'change').catch(() => {});
  else if (input.invitedUsers || input.invitedStudents) sendInvites(meeting, req.user, 'invite').catch(() => {});
  res.json({ success: true, message: 'تم حفظ التعديلات', data: view(meeting, relation(req.user, meeting, profile)) });
});

// POST /api/live/meetings/:id/cancel
exports.cancelMeeting = catchAsync(async (req, res) => {
  const { meeting, rel } = await load(req, req.params.id, { need: 'moderate' });
  const next = await LiveMeeting.findOneAndUpdate({ _id: meeting._id, status: 'scheduled' }, { $set: { status: 'cancelled', endedAt: new Date(), endedBy: req.user._id } }, { returnDocument: 'after' });
  if (!next) throw new AppError('لا يمكن إلغاء اجتماع بدأ أو انتهى', 409);
  await audit.record(req.user, { action: 'live.cancel', entity: { type: 'live_meeting', id: meeting._id, label: meeting.title }, summary: 'إلغاء اجتماع مباشر' });
  sendInvites(next, req.user, 'cancel').catch(() => {});
  res.json({ success: true, message: 'تم إلغاء الاجتماع', data: view(next, rel) });
});

// بدء الغرفة على خادم الوسائط ثم تحديث الحالة (فشل الوسائط = 503 بلا أي تغيير)
async function startMeeting(user, meeting) {
  if (meeting.status === 'live') return meeting;
  if (meeting.status !== 'scheduled') throw new AppError('الاجتماع منتهٍ أو ملغى', 409);
  await media.call('createRoom', meeting.roomName, { maxParticipants: meeting.settings?.maxParticipants || 60 });
  const now = new Date();
  const next = await LiveMeeting.findOneAndUpdate({ _id: meeting._id, status: 'scheduled' }, { $set: { status: 'live', startedAt: now, startedBy: user._id, lastActivityAt: now }, $inc: { 'state.version': 1 } }, { returnDocument: 'after' });
  if (!next) return LiveMeeting.findById(meeting._id); // بدأه مدير آخر في نفس اللحظة؛ الغرفة نفسها
  return onlineHalaqas.attachSession(await afterStart(user, next), user);
}

async function afterStart(user, next) {
  chats.set(String(next._id), []);
  await audit.record(user, { action: 'live.start', entity: { type: 'live_meeting', id: next._id, label: next.title }, summary: 'بدء اجتماع مباشر' });
  sendInvites(next, user, 'started').catch(() => {});
  return next;
}

// POST /api/live/meetings/:id/start
exports.start = catchAsync(async (req, res) => {
  const { meeting, rel } = await load(req, req.params.id, { need: 'moderate' });
  const next = await startMeeting(req.user, meeting);
  res.json({ success: true, message: 'بدأ الاجتماع', data: view(next, rel) });
});

// POST /api/live/sessions/:sessionId/start — بدء/فتح الجلسة المباشرة لجلسة تعليمية (واحدة لكل جلسة)
exports.startForSession = catchAsync(async (req, res) => {
  if (!isId(req.params.sessionId)) throw new AppError('الجلسة غير موجودة', 404);
  const session = await HalaqaReport.findById(req.params.sessionId).select('halaqa day date').lean();
  if (!session) throw new AppError('الجلسة غير موجودة', 404);
  const profile = await profileOf(req.user);
  if (!STAFF.includes(req.user.role) || (!profile.all && !profile.halaqas.includes(idStr(session.halaqa)))) throw new AppError('الجلسة غير موجودة', 404);
  const existing = await LiveMeeting.findOne({ session: session._id, status: { $in: ['scheduled', 'live'] } }) || await onlineHalaqas.adopt(session);
  if (existing) {
    const next = await startMeeting(req.user, existing);
    return res.json({ success: true, data: view(next, relation(req.user, next, profile)) });
  }
  // لا اجتماع مجدول يتيم: الغرفة تُنشأ على خادم الوسائط أولًا، ثم يُكتب الاجتماع «جاريًا» مباشرة.
  // فشل الوسائط = 503 بلا أي كتابة. فشل الكتابة بعد إنشاء الغرفة = حذف الغرفة (أفضل جهد).
  const halaqa = await Halaqa.findById(session.halaqa).select('name').lean();
  const _id = new mongoose.Types.ObjectId();
  const roomName = `waed-${_id}`;
  const settings = defaultSettings('halaqa');
  await media.call('createRoom', roomName, { maxParticipants: settings.maxParticipants });
  const now = new Date();
  let created;
  try {
    created = await LiveMeeting.create({
      _id, roomName, title: `${halaqa?.name || 'الحلقة'} — جلسة ${session.day || ''}`.trim(), type: 'halaqa',
      halaqa: session.halaqa, session: session._id, scheduledStart: now, durationMin: 90,
      host: req.user._id, createdBy: req.user._id, settings,
      status: 'live', startedAt: now, startedBy: req.user._id, lastActivityAt: now, state: { version: 1 },
    });
  } catch (e) {
    await media.tryCall('deleteRoom', roomName);
    if (e.code !== 11000) throw e;
    // سباق: مدير آخر فتح جلسة مباشرة لنفس الجلسة الآن ← نستخدمها
    const other = await LiveMeeting.findOne({ session: session._id, status: { $in: ['scheduled', 'live'] } });
    if (!other) throw e;
    const next = await startMeeting(req.user, other);
    return res.json({ success: true, data: view(next, relation(req.user, next, profile)) });
  }
  const next = await afterStart(req.user, created);
  res.json({ success: true, data: view(next, relation(req.user, next, profile)) });
});

// POST /api/live/meetings/:id/end
exports.end = catchAsync(async (req, res) => {
  const { meeting, rel } = await load(req, req.params.id, { need: 'moderate' });
  const now = new Date();
  const next = await LiveMeeting.findOneAndUpdate({ _id: meeting._id, status: 'live' }, { $set: { status: 'ended', endedAt: now, endedBy: req.user._id, endReason: 'host', 'state.waiting': [], 'state.hands': [], 'state.queue': [], 'state.currentReciter': null }, $inc: { 'state.version': 1 } }, { returnDocument: 'after' });
  if (!next) throw new AppError('الاجتماع ليس جاريًا', 409);
  await broadcast(next, 'ended');
  await media.tryCall('deleteRoom', next.roomName);
  chats.delete(String(next._id));
  wake(String(next._id));
  events.kick(); // يغلق فترات الحضور المفتوحة تحت قفل الأحداث
  await audit.record(req.user, { action: 'live.end', entity: { type: 'live_meeting', id: next._id, label: next.title }, summary: 'إنهاء اجتماع مباشر' });
  notifyObservers(next, 'ended', req.user).catch(() => {});
  res.json({ success: true, message: 'انتهى الاجتماع', data: view(next, rel) });
});

// ===== الدخول =====
function displayName(user, rel) {
  if (user.role === 'parent') return `${user.name} (ولي أمر)`.slice(0, 120); // أسماء الأبناء في الوصف فقط
  return user.name;
}

// POST /api/live/meetings/:id/join — يرجع توكنًا قصير العمر أو وضع الانتظار
exports.join = catchAsync(async (req, res) => {
  limit(`join:${req.user._id}`, 30, 60 * 1000);
  const { meeting, rel } = await load(req, req.params.id);
  const uid = idStr(req.user);
  if ((meeting.state?.removed || []).some((r) => idStr(r.user) === uid) && !rel.moderator) throw new AppError('تمت إزالتك من هذا الاجتماع ولا يمكنك الدخول مرة أخرى', 403);
  if (!rel.join) throw new AppError(meeting.status === 'cancelled' ? 'أُلغي هذا الاجتماع' : meeting.status === 'ended' ? 'انتهى هذا الاجتماع' : 'لا يمكنك دخول هذا الاجتماع', 403);
  if (meeting.status !== 'live') throw new AppError('لم يبدأ الاجتماع بعد. ستصلك رسالة عند بدئه.', 409, 'NOT_STARTED');
  const admitted = has(meeting.state?.admitted, uid);
  if (!rel.moderator && !admitted) {
    if (meeting.state?.locked) throw new AppError('الاجتماع مقفل حاليًا من المعلم', 423, 'LOCKED');
    if (meeting.settings?.waitingRoom) {
      if (!(meeting.state.waiting || []).some((w) => idStr(w.user) === uid)) {
        const next = await mutate(meeting, { $push: { 'state.waiting': { user: req.user._id, name: displayName(req.user, rel), at: new Date() } } });
        await broadcast(next, 'waiting');
      }
      return res.status(202).json({ success: true, data: { waiting: true } });
    }
  }
  const role = req.user.role;
  await LiveParticipation.updateOne(
    { meeting: meeting._id, user: req.user._id },
    { $set: { name: displayName(req.user, rel), role, moderator: rel.moderator, companion: role === 'parent', students: rel.students } },
    { upsert: true },
  );
  const sources = grantsFor(meeting, { user: uid, role, moderator: rel.moderator });
  const cfg = media.config();
  const token = await media.call('token', {
    room: meeting.roomName, identity: uid, name: displayName(req.user, rel),
    metadata: JSON.stringify({ role, label: rel.label, moderator: rel.moderator, companion: role === 'parent' }),
    sources, canPublishData: false, ttl: cfg.ttl,
  });
  res.json({ success: true, data: { token, url: cfg.publicUrl, identity: uid, sources, moderator: rel.moderator, ttl: cfg.ttl } });
});

// GET /api/live/meetings/:id/admission?wait=25 — انتظار قرار المعلم (long-poll)
exports.admission = catchAsync(async (req, res) => {
  const uid = idStr(req.user);
  const status = async () => {
    const m = await LiveMeeting.findById(req.params.id).select('status state.admitted state.waiting state.removed').lean();
    if (!m || m.status !== 'live') return 'closed';
    if ((m.state?.removed || []).some((r) => idStr(r.user) === uid)) return 'removed';
    if (has(m.state?.admitted, uid)) return 'admitted';
    if ((m.state?.waiting || []).some((w) => idStr(w.user) === uid)) return 'waiting';
    return 'rejected';
  };
  await load(req, req.params.id);
  let s = await status();
  const wait = Math.min(Math.max(Number(req.query.wait) || 0, 0), 25);
  if (s === 'waiting' && wait) {
    const key = `${req.params.id}:${uid}`;
    await new Promise((resolve) => {
      const set = waiters.get(key) || new Set();
      const done = () => { clearTimeout(timer); set.delete(done); resolve(); };
      const timer = setTimeout(done, wait * 1000);
      set.add(done); waiters.set(key, set);
      req.on('close', done);
    });
    s = await status();
  }
  res.json({ success: true, data: { status: s } });
});

// GET /api/live/meetings/:id/state — الحالة الحية (يُعاد جلبها عند كل إشارة تغيير وعند إعادة الاتصال)
exports.state = catchAsync(async (req, res) => {
  const { meeting, rel } = await load(req, req.params.id);
  const st = meeting.state || {};
  const uid = idStr(req.user);
  const reciter = st.currentReciter ? await LiveParticipation.findOne({ meeting: meeting._id, user: st.currentReciter }).select('name students').lean() : null;
  const p = await LiveParticipation.findOne({ meeting: meeting._id, user: uid }).select('role moderator').lean();
  const rooms = st.breakouts || [];
  const people = rooms.length ? await LiveParticipation.find({ meeting: meeting._id, user: { $in: rooms.flatMap((r) => r.members) } }).select('user name moderator').lean() : [];
  const personOf = new Map(people.map((x) => [idStr(x.user), x]));
  res.json({
    success: true,
    data: {
      breakouts: rooms.map((r) => ({
        id: r._id, name: r.name,
        members: r.members.filter((u) => personOf.has(idStr(u)) && !isRemoved(meeting, u)).map((u) => ({ user: u, name: personOf.get(idStr(u)).name, moderator: Boolean(personOf.get(idStr(u)).moderator) })),
      })),
      announcer: rooms.length ? st.announcer || null : null,
      status: meeting.status, version: st.version || 0, locked: Boolean(st.locked), settings: meeting.settings,
      hands: (st.hands || []).map((h) => ({ user: h.user, name: h.name, at: h.at })),
      queue: (st.queue || []).map((h) => ({ user: h.user, name: h.name, at: h.at })),
      currentReciter: st.currentReciter ? { user: st.currentReciter, name: reciter?.name || '', students: rel.moderator ? reciter?.students || [] : undefined } : null,
      speakers: st.speakers || [], videoBlocked: st.videoBlocked || [], reference: st.reference?.surah ? st.reference : null,
      waiting: rel.moderator ? (st.waiting || []).map((w) => ({ user: w.user, name: w.name, at: w.at })) : undefined,
      me: { room: roomOf(st, uid)?._id || null, moderator: rel.moderator, host: rel.host, label: rel.label, sources: grantsFor(meeting, { user: uid, role: p?.role || req.user.role, moderator: rel.moderator }), handRaised: (st.hands || []).some((h) => idStr(h.user) === uid) },
      chat: (meeting.settings?.chat !== false || rel.moderator) && (rel.moderator || !isRemoved(meeting, uid)) ? chatOf(meeting._id).filter((m) => !m.to || rel.moderator || m.to.includes(uid)).slice(-50).map(({ to, ...m }) => m) : [],
    },
  });
});

// POST /api/live/meetings/:id/hand { raised }
exports.hand = catchAsync(async (req, res) => {
  limit(`hand:${req.user._id}`, 20, 60 * 1000);
  const { meeting } = await load(req, req.params.id);
  const uid = idStr(req.user);
  const p = await LiveParticipation.exists({ meeting: meeting._id, user: uid });
  if (!p) throw new AppError('ادخل الاجتماع أولًا', 409);
  if (isRemoved(meeting, uid)) throw new AppError('تمت إزالتك من هذا الاجتماع', 403);
  const raised = req.body?.raised === true;
  const already = (meeting.state?.hands || []).some((h) => idStr(h.user) === uid);
  if (raised === already) return res.json({ success: true, data: { raised } });
  const name = (await LiveParticipation.findOne({ meeting: meeting._id, user: uid }).select('name').lean())?.name || req.user.name;
  const next = await mutate(meeting, raised ? { $push: { 'state.hands': { user: req.user._id, name, at: new Date() } } } : { $pull: { 'state.hands': { user: req.user._id } } });
  await broadcast(next);
  res.json({ success: true, data: { raised } });
});

// POST /api/live/meetings/:id/chat { text } — رسالة للجميع فقط (لا رسائل خاصة)، تُبث من الخادم وتبقى في الذاكرة حتى نهاية الاجتماع
exports.chat = catchAsync(async (req, res) => {
  limit(`chat:${req.user._id}`, 10, 15 * 1000);
  const { meeting, rel } = await load(req, req.params.id);
  if (meeting.status !== 'live') throw new AppError('الاجتماع ليس جاريًا', 409);
  if (meeting.settings?.chat === false && !rel.moderator) throw new AppError('الدردشة متوقفة من المعلم', 403);
  const uid = idStr(req.user);
  const p = await LiveParticipation.findOne({ meeting: meeting._id, user: uid }).select('name').lean();
  if (!p) throw new AppError('ادخل الاجتماع أولًا', 409);
  if ((meeting.state?.removed || []).some((r) => idStr(r.user) === uid)) throw new AppError('تمت إزالتك من هذا الاجتماع', 403);
  const body = text(req.body?.text, 500, 'الرسالة', true);
  const msg = { id: new mongoose.Types.ObjectId().toString(), from: uid, name: p.name, label: rel.label, moderator: rel.moderator, text: body, at: new Date() };
  const room = roomOf(meeting.state, uid);
  if (room) msg.room = room.name;
  const to = await chatAudience(meeting, uid, rel.moderator);
  const list = chatOf(meeting._id);
  list.push(to ? { ...msg, to } : msg);
  if (list.length > CHAT_KEEP) list.splice(0, list.length - CHAT_KEEP);
  chats.set(String(meeting._id), list);
  await media.tryCall('sendData', meeting.roomName, { t: 'chat', msg }, { topic: 'chat', ...(to ? { to } : {}) });
  res.status(201).json({ success: true, data: msg });
});

// ===== إدارة الغرفة =====
const ACTIONS = ['mute', 'speak_grant', 'speak_revoke', 'video_block', 'video_allow', 'remove', 'admit', 'reject', 'admit_all', 'lock', 'unlock',
  'chat_on', 'chat_off', 'chat_delete', 'speaking_mode', 'lower_hand', 'lower_all', 'queue_add', 'queue_remove', 'queue_next', 'set_reciter', 'clear_reciter',
  'reference', 'cohost_add', 'cohost_remove', 'transfer_host', 'student_video',
  'breakout_open', 'breakout_add', 'breakout_rename', 'breakout_delete', 'breakout_move', 'breakout_announce', 'breakout_close'];
const AR = {
  mute: 'كتم مشارك', speak_grant: 'منح إذن التحدث', speak_revoke: 'سحب إذن التحدث', video_block: 'منع الكاميرا', video_allow: 'السماح بالكاميرا',
  remove: 'إزالة مشارك', admit: 'قبول من الانتظار', reject: 'رفض من الانتظار', admit_all: 'قبول الجميع', lock: 'قفل الاجتماع', unlock: 'فتح الاجتماع',
  chat_on: 'تشغيل الدردشة', chat_off: 'إيقاف الدردشة', chat_delete: 'حذف رسالة', speaking_mode: 'تغيير وضع التحدث', lower_hand: 'إنزال يد', lower_all: 'إنزال كل الأيدي',
  queue_add: 'إضافة لدور التسميع', queue_remove: 'حذف من دور التسميع', queue_next: 'الطالب التالي', set_reciter: 'تعيين القارئ الحالي', clear_reciter: 'إنهاء دور القارئ',
  reference: 'تغيير الموضع في المصحف', cohost_add: 'تعيين مساعد', cohost_remove: 'إلغاء مساعد', transfer_host: 'نقل الإدارة', student_video: 'إعداد كاميرا الطلاب',
  breakout_open: 'فتح غرف داخل الاجتماع', breakout_close: 'إغلاق الغرف',
};
const AUDITED = new Set(['mute', 'speak_grant', 'speak_revoke', 'video_block', 'video_allow', 'remove', 'admit', 'reject', 'admit_all', 'lock', 'unlock', 'chat_on', 'chat_off', 'chat_delete', 'speaking_mode', 'cohost_add', 'cohost_remove', 'transfer_host', 'student_video', 'breakout_open', 'breakout_close']);

// POST /api/live/meetings/:id/moderate { action, target?, source?, mode?, enabled?, reference?, messageId?, rooms?, room?, name? }
exports.moderate = catchAsync(async (req, res) => {
  limit(`mod:${req.user._id}`, 120, 60 * 1000);
  const { meeting, rel } = await load(req, req.params.id, { need: 'moderate' });
  if (meeting.status !== 'live') throw new AppError('الاجتماع ليس جاريًا', 409);
  const b = req.body || {};
  const action = b.action;
  if (!ACTIONS.includes(action)) throw new AppError('إجراء غير معروف', 400);
  const needsTarget = ['mute', 'speak_grant', 'speak_revoke', 'video_block', 'video_allow', 'remove', 'admit', 'reject', 'lower_hand', 'queue_add', 'queue_remove', 'set_reciter', 'cohost_add', 'cohost_remove', 'transfer_host', 'breakout_move'];
  let target = null; let tp = null;
  if (needsTarget.includes(action)) {
    if (!isId(b.target)) throw new AppError('المشارك غير صحيح', 400);
    target = b.target;
    tp = await LiveParticipation.findOne({ meeting: meeting._id, user: target }).select('name role moderator').lean();
    const waiting = (meeting.state?.waiting || []).find((w) => idStr(w.user) === target);
    if (!tp && !(['admit', 'reject'].includes(action) && waiting)) throw new AppError('المشارك ليس في هذا الاجتماع', 404);
    tp = tp || { name: waiting.name };
    const isHost = idStr(meeting.host) === target;
    // لا يُطرد أو يُكتم المضيف، ولا يطرد مساعدٌ مديرًا آخر (المضيف والإدارة فقط)
    if (isHost && ['mute', 'remove', 'video_block', 'speak_revoke'].includes(action)) throw new AppError('لا يمكن تطبيق هذا الإجراء على مضيف الاجتماع', 403);
    if (tp.moderator && action === 'remove' && !(rel.host || req.user.role === 'admin')) throw new AppError('إزالة مدير آخر للمضيف أو الإدارة فقط', 403);
    if (target === idStr(req.user) && ['remove', 'transfer_host'].includes(action)) throw new AppError('لا يمكن تطبيق هذا الإجراء على نفسك', 400);
  }
  const oid = target ? new mongoose.Types.ObjectId(target) : null;
  let update = null; let permsFor = null; let note = null; let next = null;
  const findRoom = (rooms) => {
    const room = rooms.find((r) => idStr(r) === String(b.room || ''));
    if (!room) throw new AppError('الغرفة غير موجودة', 404);
    return room;
  };
  switch (action) {
    case 'mute': {
      const source = b.source || 'microphone';
      if (!['microphone', 'camera', 'screen_share'].includes(source)) throw new AppError('المصدر غير صحيح', 400);
      await media.call('mute', meeting.roomName, target, source); // كتم فقط؛ لا يوجد إلغاء كتم عن بُعد
      if (source === 'screen_share') await media.tryCall('mute', meeting.roomName, target, 'screen_share_audio');
      note = source;
      break;
    }
    case 'speak_grant': update = { $addToSet: { 'state.speakers': oid }, $pull: { 'state.hands': { user: oid } } }; permsFor = [target]; break;
    case 'speak_revoke': update = { $pull: { 'state.speakers': oid } }; permsFor = [target]; break;
    case 'video_block': update = { $addToSet: { 'state.videoBlocked': oid } }; permsFor = [target]; break;
    case 'video_allow': update = { $pull: { 'state.videoBlocked': oid } }; permsFor = [target]; break;
    case 'remove':
      update = { $push: { 'state.removed': { user: oid, at: new Date(), by: req.user._id } }, $pull: { 'state.admitted': oid, 'state.hands': { user: oid }, 'state.queue': { user: oid }, 'state.speakers': oid, 'state.waiting': { user: oid } }, $pullAll: { cohosts: [oid] } };
      if (idStr(meeting.state?.currentReciter) === target) update.$set = { 'state.currentReciter': null };
      break;
    case 'admit': update = { $addToSet: { 'state.admitted': oid }, $pull: { 'state.waiting': { user: oid } } }; break;
    case 'reject': update = { $pull: { 'state.waiting': { user: oid } } }; break;
    case 'admit_all': update = { $addToSet: { 'state.admitted': { $each: (meeting.state?.waiting || []).map((w) => w.user) } }, $set: { 'state.waiting': [] } }; break;
    case 'lock': update = { $set: { 'state.locked': true } }; break;
    case 'unlock': update = { $set: { 'state.locked': false } }; break;
    case 'chat_on': update = { $set: { 'settings.chat': true } }; break;
    case 'chat_off': update = { $set: { 'settings.chat': false } }; break;
    case 'chat_delete': {
      const list = chatOf(meeting._id);
      const i = list.findIndex((m) => m.id === b.messageId);
      if (i < 0) throw new AppError('الرسالة غير موجودة', 404);
      note = list[i].from; list.splice(i, 1);
      update = {};
      break;
    }
    case 'speaking_mode':
      if (!['open', 'restricted'].includes(b.mode)) throw new AppError('وضع التحدث غير صحيح', 400);
      update = { $set: { 'settings.speakingMode': b.mode } }; permsFor = 'all'; note = b.mode; break;
    case 'student_video': update = { $set: { 'settings.studentVideo': b.enabled === true } }; permsFor = 'all'; note = String(b.enabled === true); break;
    case 'lower_hand': update = { $pull: { 'state.hands': { user: oid } } }; break;
    case 'lower_all': update = { $set: { 'state.hands': [] } }; break;
    case 'queue_add':
      if ((meeting.state?.queue || []).some((q) => idStr(q.user) === target)) throw new AppError('الطالب في الدور بالفعل', 409);
      update = { $push: { 'state.queue': { user: oid, name: tp.name, at: new Date() } }, $pull: { 'state.hands': { user: oid } } }; break;
    case 'queue_remove': update = { $pull: { 'state.queue': { user: oid } } }; break;
    case 'queue_next': {
      const [head] = meeting.state?.queue || [];
      if (!head) throw new AppError('لا يوجد طلاب في الدور', 409);
      const prev = idStr(meeting.state?.currentReciter);
      update = { $set: { 'state.currentReciter': head.user }, $pull: { 'state.queue': { user: head.user }, 'state.hands': { user: head.user } } };
      permsFor = [idStr(head.user), prev].filter(Boolean); note = idStr(head.user);
      break;
    }
    case 'set_reciter': {
      const prev = idStr(meeting.state?.currentReciter);
      update = { $set: { 'state.currentReciter': oid }, $pull: { 'state.queue': { user: oid }, 'state.hands': { user: oid } } };
      permsFor = [target, prev].filter(Boolean); break;
    }
    case 'clear_reciter': update = { $set: { 'state.currentReciter': null } }; permsFor = [idStr(meeting.state?.currentReciter)].filter(Boolean); break;
    case 'reference': {
      const r = b.reference || {};
      const surah = Number(r.surah); const ayah = Number(r.ayah || 1); const page = Number(r.page || 0);
      if (!Number.isInteger(surah) || surah < 1 || surah > 114 || !Number.isInteger(ayah) || ayah < 1 || ayah > 286 || !Number.isInteger(page) || page < 0 || page > 604) throw new AppError('الموضع غير صحيح', 400);
      update = { $set: { 'state.reference': { surah, ayah, page: page || undefined } } }; break;
    }
    case 'cohost_add':
    case 'cohost_remove':
    case 'transfer_host': {
      if (!(rel.host || req.user.role === 'admin')) throw new AppError('هذا الإجراء للمضيف أو الإدارة فقط', 403);
      if (!STAFF.includes(tp.role)) throw new AppError('المساعد يجب أن يكون من الطاقم', 400);
      if (action === 'cohost_add') update = { $addToSet: { cohosts: oid } };
      else if (action === 'cohost_remove') update = { $pull: { cohosts: oid } };
      else update = { $set: { host: oid }, $addToSet: { cohosts: meeting.host } };
      break;
    }
    case 'breakout_open': {
      const input = Array.isArray(b.rooms) ? b.rooms : [];
      if (!input.length || input.length > MAX_ROOMS) throw new AppError(`عدد الغرف بين 1 و${MAX_ROOMS}`, 400);
      const wanted = input.map((r, i) => ({ name: roomName(r?.name, i), members: ids(r?.members, 300, 'المشاركون في الغرفة') }));
      // من دخلوا الاجتماع فعلًا وليسوا مديرين، وكل واحد في غرفة واحدة
      const free = new Set((await LiveParticipation.find({ meeting: meeting._id, user: { $in: wanted.flatMap((r) => r.members) }, moderator: { $ne: true } }).select('user').lean()).map((p) => idStr(p.user)));
      const rooms = wanted.map((r) => ({ _id: new mongoose.Types.ObjectId(), name: r.name, members: r.members.filter((u) => !isRemoved(meeting, u) && free.delete(u)) }));
      next = await mutateRooms(meeting, (now) => { if (now.length) throw new AppError('الغرف مفتوحة بالفعل', 409); return rooms; }, { 'state.announcer': null });
      permsFor = rooms.flatMap((r) => r.members); note = String(rooms.length);
      break;
    }
    case 'breakout_add':
      next = await mutateRooms(meeting, (rooms) => {
        if (!rooms.length) throw new AppError('افتح الغرف أولًا', 409);
        if (rooms.length >= MAX_ROOMS) throw new AppError(`الحد الأقصى ${MAX_ROOMS} غرفة`, 400);
        let i = rooms.length;
        while (!b.name && rooms.some((r) => r.name === roomName('', i))) i += 1; // رقم غير مستخدم بعد حذف غرفة
        rooms.push({ _id: new mongoose.Types.ObjectId(), name: roomName(b.name, i), members: [] });
      });
      break;
    case 'breakout_rename': {
      const name = text(b.name, 40, 'اسم الغرفة', true);
      next = await mutateRooms(meeting, (rooms) => { findRoom(rooms).name = name; });
      break;
    }
    case 'breakout_delete':
      next = await mutateRooms(meeting, (rooms) => {
        const room = findRoom(rooms);
        permsFor = room.members;
        return rooms.filter((r) => r !== room);
      });
      break;
    case 'breakout_move': // room فارغة = الغرفة الرئيسية. المدير يتنقل بنفسه فقط
      if (tp.moderator && target !== idStr(req.user)) throw new AppError('المدير يختار غرفته بنفسه', 403);
      if (isRemoved(meeting, target)) throw new AppError('المشارك ليس في هذا الاجتماع', 404);
      next = await mutateRooms(meeting, (rooms) => {
        const room = b.room ? findRoom(rooms) : null;
        for (const r of rooms) r.members = r.members.filter((u) => u !== target);
        room?.members.push(target);
      });
      permsFor = [target];
      break;
    case 'breakout_announce':
      if (!meeting.state?.breakouts?.length) throw new AppError('افتح الغرف أولًا', 409);
      update = { $set: { 'state.announcer': b.enabled === true ? req.user._id : null } };
      break;
    case 'breakout_close':
      next = await mutateRooms(meeting, (rooms) => { permsFor = rooms.flatMap((r) => r.members); return []; }, { 'state.announcer': null });
      break;
    default: break;
  }
  next = next || (update ? await mutate(meeting, update) : meeting);
  if (['cohost_add', 'cohost_remove', 'transfer_host'].includes(action)) {
    // تحديث حالة الإدارة المخزنة للمشارك ثم صلاحياته
    const ids = action === 'transfer_host' ? [target, idStr(meeting.host)] : [target];
    for (const u of ids) {
      const doc = await User.findById(u).select('role').lean();
      const r = doc ? relation(doc, next, await profileOf(doc)) : { moderator: false };
      await LiveParticipation.updateOne({ meeting: next._id, user: u }, { $set: { moderator: r.moderator } });
    }
    permsFor = ids;
  }
  if (action === 'remove') {
    await media.tryCall('removeParticipant', next.roomName, target);
    wake(String(next._id), target);
  }
  if (['admit', 'reject', 'admit_all'].includes(action)) wake(String(next._id), action === 'admit_all' ? null : target);
  if (permsFor) await applyPermissions(next, permsFor === 'all' ? null : permsFor);
  if (action === 'chat_delete') await media.tryCall('sendData', next.roomName, { t: 'chat_delete', id: b.messageId }, { topic: 'chat' });
  else if (update || next !== meeting) await broadcast(next);
  if (AUDITED.has(action)) {
    await audit.record(req.user, { action: `live.${action}`, entity: { type: 'live_meeting', id: next._id, label: next.title }, summary: `${AR[action]}${tp?.name ? `: ${tp.name}` : ''}`, meta: { target, note } });
  }
  res.json({ success: true, message: 'تم', data: { version: next.state?.version || 0 } });
});

// ===== الحضور =====
// GET /api/live/meetings/:id/attendance — حضور الاتصال مقابل الحضور الرسمي (لا كتابة تلقائية أبدًا)
exports.attendance = catchAsync(async (req, res) => {
  const { meeting } = await load(req, req.params.id, { need: 'moderate' });
  const parts = await LiveParticipation.find({ meeting: meeting._id }).lean();
  const start = meeting.startedAt || meeting.scheduledStart;
  const end = meeting.endedAt || new Date();
  const span = Math.max(60, Math.round((end - start) / 1000));
  const now = new Date();
  const secondsOf = (p) => (p.totalSeconds || 0) + (p.intervals || []).filter((i) => !i.leftAt).reduce((s, i) => s + Math.round((now - i.joinedAt) / 1000), 0);
  const participants = parts.map((p) => ({
    user: p.user, name: p.name, role: p.role, companion: p.companion, students: p.students,
    seconds: secondsOf(p), firstJoinAt: p.firstJoinAt || null, lastLeaveAt: p.lastLeaveAt || null,
    joinCount: p.joinCount || 0, disconnects: p.disconnects || 0, connected: (p.intervals || []).some((i) => !i.leftAt),
    intervals: (p.intervals || []).map((i) => ({ joinedAt: i.joinedAt, leftAt: i.leftAt || null, source: i.source })),
  }));
  // الطلاب المتوقعون: طلاب الحلقة النشطون أو المدعوون
  const or = [];
  if (meeting.type === 'halaqa' && meeting.halaqa) or.push({ halaqa: meeting.halaqa, active: true }, { _id: { $in: await enrolledStudentIds([meeting.halaqa]) }, active: true });
  if (meeting.invitedStudents?.length) or.push({ _id: { $in: meeting.invitedStudents } });
  const students = or.length ? await Student.find({ $or: or }).select('fullName').sort('fullName').limit(300).lean() : [];
  const manual = meeting.session ? await FollowUp.find({ report: meeting.session, student: { $in: students.map((s) => s._id) } }).select('student attendance attendanceSource').lean() : [];
  const manualOf = new Map(manual.map((m) => [idStr(m.student), m]));
  const rows = students.map((s) => {
    const mine = participants.filter((p) => (p.students || []).some((x) => idStr(x) === idStr(s._id)));
    const seconds = mine.reduce((a, p) => Math.max(a, p.seconds), 0);
    const first = mine.map((p) => p.firstJoinAt).filter(Boolean).sort((a, b) => a - b)[0] || null;
    let suggested = 'absent';
    if (seconds > 0) {
      const late = first && (first - start) > 10 * 60 * 1000;
      suggested = seconds >= span * 0.5 ? (late ? 'late' : 'present') : late ? 'late' : null; // null = اتصال جزئي ← قرار المعلم
    }
    const m = manualOf.get(idStr(s._id));
    return { student: s._id, fullName: s.fullName, seconds, firstJoinAt: first, via: mine.map((p) => (p.companion ? 'parent' : 'student')), suggested, official: m?.attendance || null, officialSource: m?.attendanceSource || null };
  });
  res.json({ success: true, data: { meeting: { _id: meeting._id, status: meeting.status, session: meeting.session, startedAt: meeting.startedAt, endedAt: meeting.endedAt, spanSeconds: span, attendanceReviewedAt: meeting.attendanceReviewedAt }, students: rows, participants } });
});

// POST /api/live/meetings/:id/attendance-reviewed — يُستدعى بعد اعتماد المعلم للحضور عبر واجهة الجلسة
exports.markReviewed = catchAsync(async (req, res) => {
  const { meeting } = await load(req, req.params.id, { need: 'moderate' });
  await LiveMeeting.updateOne({ _id: meeting._id }, { $set: { attendanceReviewedAt: new Date(), attendanceReviewedBy: req.user._id } });
  await audit.record(req.user, { action: 'live.attendance_review', entity: { type: 'live_meeting', id: meeting._id, label: meeting.title }, summary: 'مراجعة حضور جلسة مباشرة' });
  res.json({ success: true, message: 'تم تسجيل المراجعة' });
});

// ===== webhook خادم الوسائط =====
// POST /api/live/webhook (raw body + توقيع JWT يحتوي sha256 للجسم)
exports.webhook = async (req, res) => {
  if (!media.enabled()) return res.status(503).json({ success: false }); // خاملة: لا تخزين لأي حدث
  try {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    if (!raw || raw.length > 64 * 1024) return res.status(400).json({ success: false });
    let ev;
    try { ev = await media.call('receiveWebhook', raw, req.get('Authorization') || ''); } catch (e) {
      return res.status(e.statusCode === 503 && !media.enabled() ? 503 : 401).json({ success: false });
    }
    await events.ingest(ev);
    events.kick();
    return res.json({ success: true });
  } catch (e) {
    console.error('[live] webhook:', e.message);
    return res.status(500).json({ success: false }); // يعيد خادم الوسائط المحاولة
  }
};

// GET /api/live/invitees?q= — أسماء الطاقم النشط فقط لاختيار المدعوين (للطاقم؛ لا أرقام هواتف ولا طلاب)
exports.invitees = catchAsync(async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 40) : '';
  const filter = { active: true, role: { $in: STAFF }, _id: { $ne: req.user._id }, ...media.audienceFilter() };
  if (q) filter.name = { $regex: escape(q), $options: 'i' };
  const rows = await User.find(filter).select('name role').sort('name').limit(30).lean();
  res.json({ success: true, data: rows.map((u) => ({ _id: u._id, name: u.name, role: u.role })) });
});

// ===== تشغيل (الإدارة) =====
// GET /api/live/ops — حالة الخدمة والأحداث بدون أي بيانات شخصية
exports.ops = catchAsync(async (req, res) => {
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const [live, scheduled, pending, failed, last] = await Promise.all([
    LiveMeeting.countDocuments({ status: 'live' }),
    LiveMeeting.countDocuments({ status: 'scheduled', scheduledStart: { $gte: new Date() } }),
    LiveEvent.countDocuments({ status: 'pending' }),
    LiveEvent.countDocuments({ status: 'failed', createdAt: { $gte: since } }),
    LiveEvent.findOne().sort({ createdAt: -1 }).select('createdAt').lean(),
  ]);
  let media_ = { configured: media.enabled(), reachable: null, rooms: null };
  if (media_.configured) {
    try { const rooms = await media.call('listRooms'); media_ = { ...media_, reachable: true, rooms: rooms.length, participants: rooms.reduce((s, r) => s + (r.numParticipants || 0), 0) }; } catch { media_.reachable = false; }
  }
  // وضع التجربة: عدد المسجلين في الإعداد مقابل الحسابات النشطة المطابقة (يكشف رقمًا مكتوبًا خطأ) بلا أسماء أو أرقام
  const audience = media.isPublic() ? { mode: 'all' } : { mode: 'trial', configured: media.trialUsers().length, matched: await User.countDocuments({ active: true, ...media.audienceFilter() }) };
  res.json({ success: true, data: { audience, meetings: { live, scheduled }, events: { pending, failed24h: failed, lastAt: last?.createdAt || null }, media: media_, usage: await monthUsage() } });
});

exports.sendInvites = sendInvites;
exports.notifyObservers = notifyObservers;
exports.defaultSettings = defaultSettings;
exports.forgetChat = (id) => { chats.delete(String(id)); wake(String(id)); };
exports._test = { chats, waiters, grantsFor };
