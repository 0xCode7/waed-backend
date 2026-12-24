// معالجة أحداث خادم الوسائط لـ WAED Live — صندوق وارد دائم (LiveEvent) بدل الأحداث في الذاكرة:
// 1) الـwebhook يُتحقق من توقيعه ثم يُحفظ بمعرفه الفريد (التكرار يُتجاهل) ويُرد فورًا.
// 2) المعالجة بقفل واحد (live-events) فورًا عبر setImmediate، ويعيدها المجدول كل دقيقة لأي حدث متبقٍ
//    (إعادة تشغيل الخادم لا تُضيع حدثًا — بخلاف قيد أحداث الأتمتة PR-01).
// 3) المصالحة الدورية تقارن المتصلين فعلًا بالفترات المفتوحة (أحداث مفقودة أو متأخرة).
// كل ما يعدّل فترات الحضور يمر من هنا تحت نفس القفل ← لا سباق بين webhook والمصالحة وإنهاء الاجتماع.
const { LiveMeeting, LiveParticipation, LiveEvent } = require('../models/liveMeetingModel');
const User = require('../models/userModel');
const media = require('./liveMedia');
const { acquire, release } = require('./jobs');

const LOCK = 'live-events';
const MAX_ATTEMPTS = 5;
const HANDLED = ['participant_joined', 'participant_left', 'participant_connection_aborted', 'room_finished', 'room_started'];
const isId = (s) => /^[a-f0-9]{24}$/i.test(String(s || ''));

// يحفظ حدثًا متحققًا منه. يرجع false لو كان مكررًا.
async function ingest(ev) {
  const eventId = String(ev.id || '');
  if (!eventId) return false;
  const doc = {
    eventId,
    event: String(ev.event || ''),
    room: ev.room?.name || '',
    identity: ev.participant?.identity || '',
    occurredAt: ev.createdAt ? new Date(Number(ev.createdAt) * 1000) : new Date(),
    payload: { joinedAt: ev.participant?.joinedAt ? Number(ev.participant.joinedAt) : undefined },
    status: HANDLED.includes(String(ev.event)) ? 'pending' : 'ignored',
  };
  try { await LiveEvent.create(doc); return true; } catch (e) { if (e.code === 11000) return false; throw e; }
}

function openInterval(p) { return (p.intervals || []).find((i) => !i.leftAt); }
function closeInterval(p, at, source) {
  const open = openInterval(p);
  if (!open) return false;
  const end = at < open.joinedAt ? open.joinedAt : at;
  open.leftAt = end;
  if (source === 'reconcile' || source === 'end') open.source = open.source || source;
  p.totalSeconds = (p.totalSeconds || 0) + Math.round((end - open.joinedAt) / 1000);
  p.lastLeaveAt = end;
  return true;
}

// هل يُسمح لهذه الهوية بالبقاء في الغرفة؟ (المحذوف أو الحساب الموقوف أو الخارج من قائمة التجربة يُطرد حتى لو كان توكنه ما زال صالحًا)
async function mayStay(meeting, identity) {
  if (meeting.status !== 'live') return false;
  if ((meeting.state?.removed || []).some((r) => String(r.user) === identity)) return false;
  if (!isId(identity)) return false;
  return Boolean(await User.exists({ $and: [{ _id: identity, active: true }, media.audienceFilter()] }));
}

async function onJoined(meeting, identity, at) {
  if (!(await mayStay(meeting, identity))) {
    await media.tryCall('removeParticipant', meeting.roomName, identity);
    return 'kicked';
  }
  const p = await LiveParticipation.findOne({ meeting: meeting._id, user: identity });
  if (!p) { await media.tryCall('removeParticipant', meeting.roomName, identity); return 'kicked'; } // لم يأخذ توكنًا من واعد
  if (openInterval(p)) return 'duplicate';
  p.intervals.push({ joinedAt: at, leftAt: null, source: 'webhook' });
  p.joinCount = (p.joinCount || 0) + 1;
  if (!p.firstJoinAt || at < p.firstJoinAt) p.firstJoinAt = at;
  await p.save();
  await LiveMeeting.updateOne({ _id: meeting._id }, { $set: { lastActivityAt: new Date() } });
  return 'opened';
}

async function onLeft(meeting, identity, at, aborted) {
  if (!isId(identity)) return 'foreign';
  const p = await LiveParticipation.findOne({ meeting: meeting._id, user: identity });
  if (!p || !closeInterval(p, at, 'webhook')) return 'no-open';
  if (aborted) p.disconnects = (p.disconnects || 0) + 1;
  await p.save();
  await LiveMeeting.updateOne({ _id: meeting._id }, { $set: { lastActivityAt: new Date() } });
  return 'closed';
}

async function handleOne(ev) {
  const meeting = ev.room ? await LiveMeeting.findOne({ roomName: ev.room }) : null;
  if (!meeting) return 'unknown-room';
  if (ev.event === 'participant_joined') return onJoined(meeting, ev.identity, ev.occurredAt);
  if (ev.event === 'participant_left') return onLeft(meeting, ev.identity, ev.occurredAt, false);
  if (ev.event === 'participant_connection_aborted') return onLeft(meeting, ev.identity, ev.occurredAt, true);
  if (ev.event === 'room_finished' && meeting.status === 'live') {
    // الغرفة أُغلقت على خادم الوسائط (فراغ بعد المهلة) ← ننهي الاجتماع ونغلق الفترات
    const next = await LiveMeeting.findOneAndUpdate({ _id: meeting._id, status: 'live' }, { $set: { status: 'ended', endedAt: ev.occurredAt, endReason: 'empty' } }, { returnDocument: 'after' });
    await closeAllFor(meeting._id, ev.occurredAt, 'end');
    if (next) require('../controllers/liveController').notifyObservers(next, 'ended').catch(() => {});
    return 'ended';
  }
  return 'noop';
}

async function closeAllFor(meetingId, at, source) {
  const list = await LiveParticipation.find({ meeting: meetingId, intervals: { $elemMatch: { leftAt: null } } });
  for (const p of list) { closeInterval(p, at, source); await p.save(); }
  return list.length;
}

// الاجتماعات المنتهية التي ما زالت لها فترات مفتوحة
async function closeEnded() {
  const ids = await LiveParticipation.distinct('meeting', { intervals: { $elemMatch: { leftAt: null } } });
  if (!ids.length) return 0;
  const ended = await LiveMeeting.find({ _id: { $in: ids }, status: { $in: ['ended', 'cancelled'] } }).select('endedAt updatedAt').lean();
  let n = 0;
  for (const m of ended) n += await closeAllFor(m._id, m.endedAt || m.updatedAt || new Date(), 'end');
  return n;
}

async function processPending(limit = 200) {
  const list = await LiveEvent.find({ status: 'pending', attempts: { $lt: MAX_ATTEMPTS } }).sort({ occurredAt: 1, createdAt: 1 }).limit(limit);
  const out = { processed: 0, failed: 0 };
  for (const ev of list) {
    try {
      const result = await handleOne(ev);
      ev.status = 'processed'; ev.error = result; ev.processedAt = new Date();
      out.processed += 1;
    } catch (e) {
      ev.attempts += 1; ev.error = String(e.message).slice(0, 300);
      if (ev.attempts >= MAX_ATTEMPTS) ev.status = 'failed';
      out.failed += 1;
    }
    await ev.save();
  }
  out.closedOnEnd = await closeEnded();
  return out;
}

// المصالحة: المتصلون فعلًا على خادم الوسائط مقابل الفترات المفتوحة
async function reconcile() {
  const live = await LiveMeeting.find({ status: 'live' }).limit(100);
  const out = { meetings: 0, opened: 0, closed: 0, kicked: 0, skipped: 0 };
  const now = new Date();
  for (const meeting of live) {
    let present;
    try { present = await media.call('listParticipants', meeting.roomName); } catch { out.skipped += 1; continue; } // الوسائط غير متاحة ← لا نغيّر شيئًا
    out.meetings += 1;
    const ids = new Set();
    for (const part of present || []) {
      const identity = String(part.identity);
      if (!(await mayStay(meeting, identity))) { await media.tryCall('removeParticipant', meeting.roomName, identity); out.kicked += 1; continue; }
      ids.add(identity);
      if (!isId(identity)) continue;
      const p = await LiveParticipation.findOne({ meeting: meeting._id, user: identity });
      if (p && !openInterval(p)) {
        const joined = part.joinedAt ? new Date(Number(part.joinedAt) * 1000) : now;
        const last = p.lastLeaveAt && joined < p.lastLeaveAt ? p.lastLeaveAt : joined;
        p.intervals.push({ joinedAt: last, leftAt: null, source: 'reconcile' });
        p.joinCount = (p.joinCount || 0) + 1;
        if (!p.firstJoinAt) p.firstJoinAt = last;
        await p.save(); out.opened += 1;
      }
    }
    const open = await LiveParticipation.find({ meeting: meeting._id, intervals: { $elemMatch: { leftAt: null } } });
    for (const p of open) {
      if (ids.has(String(p.user))) continue;
      const iv = openInterval(p);
      if (now - iv.joinedAt < 2 * 60 * 1000) continue; // مهلة لحدث الانضمام/المغادرة المتأخر
      closeInterval(p, now, 'reconcile'); iv.source = 'reconcile';
      await p.save(); out.closed += 1;
    }
    if (ids.size) await LiveMeeting.updateOne({ _id: meeting._id }, { $set: { lastActivityAt: now } });
  }
  return out;
}

// تشغيل فوري بعد webhook (بدون سجل JobRun لكل حدث)؛ لو القفل محجوز يكملها المجدول
let running = false; let again = false;
function kick() {
  if (running) { again = true; return; }
  running = true;
  setImmediate(async () => {
    try {
      do {
        again = false;
        if (!(await acquire(LOCK, 2 * 60 * 1000))) break;
        try { await processPending(); } finally { await release(LOCK).catch(() => {}); }
      } while (again);
    } catch (e) { console.error('[live] events:', e.message); } finally { running = false; }
  });
}

module.exports = { ingest, processPending, reconcile, closeAllFor, closeEnded, kick, LOCK, openInterval };
