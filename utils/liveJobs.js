// مهام WAED Live الدورية (من المجدول):
// - housekeeping: أحداث الوسائط المتبقية، المصالحة، إنهاء الغرف الخاملة/المنتهية، وإغلاق المؤقتة التي فات موعدها.
// - reminders: تذكير قبل البدء بربع ساعة، وتنبيه المتابعين لو مر الموعد ولم يبدأ (مرة واحدة لكل موعد، بتحديث ذري).
const { LiveMeeting } = require('../models/liveMeetingModel');
const media = require('./liveMedia');
const events = require('./liveEvents');

const STALE_MS = 30 * 60 * 1000; // غرفة جارية بلا أي متصل لمدة نصف ساعة
const OVERRUN_MS = 2 * 60 * 60 * 1000; // تجاوز المدة المخططة بساعتين

async function endMeeting(m, reason, at = new Date()) {
  const next = await LiveMeeting.findOneAndUpdate({ _id: m._id, status: 'live' }, { $set: { status: 'ended', endedAt: at, endReason: reason, 'state.waiting': [], 'state.hands': [], 'state.queue': [], 'state.currentReciter': null }, $inc: { 'state.version': 1 } }, { returnDocument: 'after' });
  if (!next) return false;
  await media.tryCall('sendData', next.roomName, { t: 'ended', v: next.state.version }, { topic: 'waed-state' });
  await media.tryCall('deleteRoom', next.roomName);
  const live = require('../controllers/liveController');
  live.forgetChat(next._id);
  live.notifyObservers(next, 'ended').catch(() => {});
  return true;
}

async function housekeeping() {
  if (!media.enabled()) return { skipped: 'disabled' }; // الميزة خاملة: لا معالجة ولا مصالحة ولا تنظيف
  const out = { events: await events.processPending(), reconcile: null, ended: 0, expired: 0 };
  if (await LiveMeeting.exists({ status: 'live' })) out.reconcile = await events.reconcile();
  const now = Date.now();
  const live = await LiveMeeting.find({ status: 'live' }).select('roomName scheduledStart durationMin startedAt lastActivityAt expiresAt type').limit(200).lean();
  for (const m of live) {
    const started = (m.startedAt || m.scheduledStart).getTime();
    const idle = now - (m.lastActivityAt || m.startedAt || m.scheduledStart).getTime();
    const plannedEnd = Math.max(started, m.scheduledStart.getTime()) + (m.durationMin || 60) * 60 * 1000;
    const reason = (m.expiresAt && m.expiresAt.getTime() < now) || now > plannedEnd + OVERRUN_MS ? 'expired' : idle > STALE_MS && (out.reconcile?.meetings || 0) > 0 ? 'stale' : null;
    if (reason && (reason === 'expired' || !(await hasPeople(m)))) out.ended += (await endMeeting(m, reason)) ? 1 : 0;
  }
  // المؤقتة التي لم تبدأ وانتهت صلاحيتها ← ملغاة
  const r = await LiveMeeting.updateMany({ status: 'scheduled', expiresAt: { $lt: new Date() } }, { $set: { status: 'cancelled', endReason: 'expired', endedAt: new Date() } });
  out.expired = r.modifiedCount || 0;
  if (out.ended) out.closedOnEnd = await events.closeEnded();
  return out;
}

async function hasPeople(m) {
  try { return ((await media.call('listParticipants', m.roomName)) || []).length > 0; } catch { return true; } // الوسائط غير متاحة ← لا نُنهي شيئًا
}

async function reminders() {
  if (!media.enabled()) return { skipped: 'disabled' };
  const now = new Date();
  const soon = new Date(now.getTime() + 15 * 60 * 1000);
  const due = await LiveMeeting.find({ status: 'scheduled', scheduledStart: { $gte: now, $lte: soon }, reminderSentAt: null }).limit(50);
  let sent = 0;
  for (const m of due) {
    const claimed = await LiveMeeting.findOneAndUpdate({ _id: m._id, reminderSentAt: null, status: 'scheduled' }, { $set: { reminderSentAt: now } }, { returnDocument: 'after' });
    if (!claimed) continue;
    await require('../controllers/liveController').sendInvites(claimed, null, 'reminder');
    sent += 1;
  }
  // لم يبدأ بعد عشر دقائق من موعده ← تنبيه واحد للإدارة ومشرف الحلقة والمضيف
  let late = 0;
  const missed = await LiveMeeting.find({ status: 'scheduled', scheduledStart: { $gte: new Date(now.getTime() - 60 * 60 * 1000), $lte: new Date(now.getTime() - 10 * 60 * 1000) } }).limit(50);
  for (const m of missed) {
    if (m.lateAlertFor?.getTime() === m.scheduledStart.getTime()) continue;
    const claimed = await LiveMeeting.findOneAndUpdate({ _id: m._id, status: 'scheduled', scheduledStart: m.scheduledStart, lateAlertFor: { $ne: m.scheduledStart } }, { $set: { lateAlertFor: m.scheduledStart } }, { returnDocument: 'after' });
    if (!claimed) continue;
    await require('../controllers/liveController').notifyObservers(claimed, 'late');
    late += 1;
  }
  return { sent, late };
}

module.exports = { housekeeping, reminders, endMeeting, enabled: () => media.enabled() };
