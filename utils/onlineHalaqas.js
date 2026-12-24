// الحلقات الأونلاين: كل حلقة نشطة طريقتها «أونلاين» أو «مختلط» ولها أيام ووقت بداية يُجهَّز لها موعد WAED Live تلقائيًا
// (اليوم وبكرة)، بدون إنشاء يدوي. التذكير قبل البدء بربع ساعة يرسله liveJobs.reminders كأي اجتماع.
// - autoKey = <الحلقة>:<اليوم> فريد: موعد واحد لليوم حتى لو أُلغي (الملغى لا يُعاد إنشاؤه).
// - تغيير وقت الحلقة أو أيامها أو طريقتها يحدّث المواعيد التي لم تبدأ، إلا موعدًا عدّله المضيف بنفسه.
// - حلقة لها رابط اجتماع خارجي (Zoom/Meet) لا يُنشأ لها موعد هنا.
const Halaqa = require('../models/halaqaModel');
const HalaqaReport = require('../models/halaqaReportModel');
const { LiveMeeting } = require('../models/liveMeetingModel');
const media = require('./liveMedia');
const { today, addDays, weekdayOf, dateFromDay } = require('./dates');
const { effectiveDays } = require('./schedule');
const { dateAtLocalTime, minutesOfTime } = require('./dailyEvaluation');

const DAYS_AHEAD = 1;
const DURATION_MIN = 90;
const MANUAL_WINDOW_MS = 4 * 3600 * 1000; // موعد يدوي قريب من موعد الحلقة ← لا نكرره
const STALE_MS = 6 * 3600 * 1000; // موعد تلقائي لم يبدأ ومر عليه 6 ساعات يُحذف (بلا أي بيانات)
const keyFor = (halaqaId, day) => `${halaqaId}:${day}`;
const isOnline = (h) => Boolean(h?.active && ['online', 'hybrid'].includes(h.deliveryMode) && !h.meetingLink && minutesOfTime(h.startTime) !== null);

function slotsFor(halaqa, now) {
  if (!isOnline(halaqa)) return [];
  const days = effectiveDays(halaqa);
  return Array.from({ length: DAYS_AHEAD + 1 }, (_, i) => addDays(today(now), i))
    .filter((day) => days.includes(weekdayOf(day)))
    .map((day) => ({ day, key: keyFor(halaqa._id, day), start: dateAtLocalTime(day, halaqa.startTime) }))
    .filter((slot) => slot.start.getTime() + DURATION_MIN * 60000 > now.getTime());
}

// { halaqaId } لحلقة واحدة بعد تعديلها، وإلا كل الحلقات (المجدول)
async function sync({ now = new Date(), halaqaId } = {}) {
  if (!media.enabled()) return { skipped: 'disabled' };
  const { defaultSettings } = require('../controllers/liveController');
  const out = { created: 0, updated: 0, removed: 0 };
  const scope = halaqaId ? { _id: halaqaId } : { active: true, deliveryMode: { $in: ['online', 'hybrid'] } };
  const halaqas = await Halaqa.find(scope).select('name teacher active deliveryMode meetingLink startTime days schedule').lean();
  const wanted = new Set();
  for (const halaqa of halaqas) {
    for (const slot of slotsFor(halaqa, now)) {
      wanted.add(slot.key);
      const existing = await LiveMeeting.findOne({ autoKey: slot.key }).select('status scheduledStart autoStart host title').lean();
      if (existing) {
        const untouched = existing.status === 'scheduled' && existing.autoStart && existing.scheduledStart.getTime() === existing.autoStart.getTime();
        const moved = untouched && existing.autoStart.getTime() !== slot.start.getTime();
        if (untouched && (moved || String(existing.host) !== String(halaqa.teacher) || existing.title !== halaqa.name)) {
          const r = await LiveMeeting.updateOne({ _id: existing._id, status: 'scheduled' }, {
            $set: { scheduledStart: slot.start, autoStart: slot.start, host: halaqa.teacher, title: halaqa.name }, ...(moved ? { $unset: { reminderSentAt: 1 } } : {}),
          });
          out.updated += r.modifiedCount;
        }
        continue;
      }
      const near = { $gte: new Date(slot.start.getTime() - MANUAL_WINDOW_MS), $lte: new Date(slot.start.getTime() + MANUAL_WINDOW_MS) };
      if (await LiveMeeting.exists({ type: 'halaqa', halaqa: halaqa._id, autoKey: null, status: { $ne: 'cancelled' }, scheduledStart: near })) continue;
      const doc = new LiveMeeting({
        title: halaqa.name, type: 'halaqa', halaqa: halaqa._id, scheduledStart: slot.start, autoStart: slot.start, autoKey: slot.key,
        durationMin: DURATION_MIN, host: halaqa.teacher, createdBy: halaqa.teacher, settings: defaultSettings('halaqa'),
      });
      doc.roomName = `waed-${doc._id}`;
      try { await doc.save(); out.created += 1; } catch (e) { if (e.code !== 11000) throw e; }
    }
  }
  // مواعيد لم تعد مطلوبة (الحلقة أصبحت حضورية/متوقفة أو تغيرت أيامها) أو فات وقتها ولم تبدأ
  const leftovers = await LiveMeeting.find({ autoKey: { $type: 'string' }, status: 'scheduled', ...(halaqaId ? { halaqa: halaqaId } : {}) }).select('autoKey scheduledStart autoStart').lean();
  const drop = leftovers.filter((m) => {
    if (m.scheduledStart.getTime() + STALE_MS < now.getTime()) return true;
    return !wanted.has(m.autoKey) && m.autoStart?.getTime() === m.scheduledStart.getTime() && m.scheduledStart > now;
  }).map((m) => m._id);
  if (drop.length) out.removed = (await LiveMeeting.deleteMany({ _id: { $in: drop }, status: 'scheduled' })).deletedCount;
  return out;
}

// بعد حفظ الحلقة: لا يُفشل الحفظ (المجدول يكملها خلال دقائق)
async function syncSafe(halaqaId) {
  try { return await sync({ halaqaId }); } catch (e) { console.error('[live] online halaqa sync:', e.message); return null; }
}

// بدء موعد الحلقة التلقائي يفتح جلسة اليوم التعليمية ويربطها به، ليُعتمد الحضور فيها مباشرة
async function attachSession(meeting, user) {
  if (!meeting?.autoKey || meeting.session) return meeting;
  try {
    const day = meeting.autoKey.split(':')[1];
    if (day !== today()) return meeting;
    const find = () => HalaqaReport.findOne({ halaqa: meeting.halaqa, day }).select('_id').lean();
    let session = await find();
    if (!session) {
      const halaqa = await Halaqa.findById(meeting.halaqa).select('teacher').lean();
      try {
        session = await HalaqaReport.create({ halaqa: meeting.halaqa, teacher: halaqa.teacher, createdBy: user._id, date: dateFromDay(day), day, status: 'open' });
      } catch (e) { if (e.code !== 11000) throw e; session = await find(); }
    }
    return (await LiveMeeting.findOneAndUpdate({ _id: meeting._id, session: null }, { $set: { session: session._id } }, { returnDocument: 'after' })) || meeting;
  } catch (e) { console.error('[live] attach session:', e.message); return meeting; }
}

// العكس: المعلم فتح البث من صفحة الجلسة ← نستخدم موعد اليوم التلقائي بدل إنشاء غرفة ثانية
async function adopt(session) {
  if (!session.day) return null;
  try {
    return await LiveMeeting.findOneAndUpdate(
      { autoKey: keyFor(session.halaqa, session.day), status: { $in: ['scheduled', 'live'] }, session: null },
      { $set: { session: session._id } }, { returnDocument: 'after' },
    );
  } catch (e) { if (e.code === 11000) return null; throw e; }
}

module.exports = { sync, syncSafe, attachSession, adopt, isOnline, slotsFor, keyFor };
