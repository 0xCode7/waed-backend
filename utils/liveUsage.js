// استهلاك WAED Live التقديري لهذا الشهر: مجموع دقائق اتصال كل المشاركين (كل اتصال يُقرّب لأعلى دقيقة).
// LiveKit لا يتيح قراءة الاستهلاك بالـAPI إلا من باقة Scale، فنحسبه من فترات الاتصال المسجلة عندنا.
// لا يشمل مشاريع أخرى على نفس حساب LiveKit، والرقم الرسمي في لوحة LiveKit.
const { LiveMeeting, LiveParticipation } = require('../models/liveMeetingModel');
const User = require('../models/userModel');
const media = require('./liveMedia');
const { notify } = require('./notify');

const limitMinutes = () => { const n = Number(process.env.LIVE_PLAN_MINUTES); return Number.isFinite(n) && n > 0 ? Math.round(n) : 5000; };
const THRESHOLDS = [100, 80];

async function monthUsage(now = new Date()) {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const parts = await LiveParticipation.find({ intervals: { $elemMatch: { $or: [{ leftAt: { $gte: from } }, { leftAt: null }] } } }).select('meeting intervals').lean();
  const byMeeting = new Map();
  for (const p of parts) {
    let minutes = 0;
    for (const i of p.intervals) {
      const start = Math.max(new Date(i.joinedAt).getTime(), from.getTime());
      const end = Math.min(i.leftAt ? new Date(i.leftAt).getTime() : now.getTime(), now.getTime());
      if (end > start) minutes += Math.ceil((end - start) / 60000);
    }
    if (minutes) byMeeting.set(String(p.meeting), (byMeeting.get(String(p.meeting)) || 0) + minutes);
  }
  const used = [...byMeeting.values()].reduce((a, b) => a + b, 0);
  const limit = limitMinutes();
  const meetings = await LiveMeeting.find({ _id: { $in: [...byMeeting.keys()] } }).select('title halaqa type').populate('halaqa', 'name').lean();
  const groups = new Map();
  for (const m of meetings) {
    const name = m.halaqa?.name || 'اجتماعات أخرى';
    const g = groups.get(name) || { name, minutes: 0, meetings: 0 };
    g.minutes += byMeeting.get(String(m._id)); g.meetings += 1;
    groups.set(name, g);
  }
  const remaining = Math.max(0, limit - used);
  const average = byMeeting.size ? Math.round(used / byMeeting.size) : null;
  return {
    month: from.toISOString().slice(0, 7), resetsAt, limit, used, remaining, percent: Math.round((used / limit) * 100),
    meetings: byMeeting.size, averagePerMeeting: average, meetingsLeft: average ? Math.floor(remaining / average) : null,
    top: [...groups.values()].sort((a, b) => b.minutes - a.minutes).slice(0, 5),
  };
}

// إشعار الإدارة مرة واحدة في الشهر عند 80% ومرة عند 100%
async function alertAdmins(now = new Date()) {
  if (!media.enabled()) return { skipped: 'disabled' };
  const usage = await monthUsage(now);
  const level = THRESHOLDS.find((t) => usage.percent >= t);
  if (!level) return { percent: usage.percent, sent: 0 };
  const admins = await User.find({ role: 'admin', active: true }).select('_id').lean();
  const sent = await notify(admins.map((u) => ({
    user: u._id, type: 'live', key: `live_usage:${usage.month}:${level}`, link: '/dashboard/live',
    title: level === 100 ? 'رصيد البث المجاني لهذا الشهر خلص تقريبًا' : 'رصيد البث المباشر قرب يخلص',
    body: `استُهلك تقريبًا ${usage.used} دقيقة من ${usage.limit}. راجع لوحة LiveKit للرقم الرسمي.`,
  })));
  return { percent: usage.percent, sent };
}

module.exports = { monthUsage, alertAdmins, limitMinutes };
