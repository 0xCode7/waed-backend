// حسابات خطة الطالب (من غير قاعدة بيانات): جدول المراجعة، والسور المتأخرة، وتوقع الوصول للهدف.
const { addDays, daysBetween, weekdayOf } = require("./dates");

const AYAHS_PER_JUZ = 6236 / 30;

// المحفوظ (سور فيها حفظ) مقسوم على cycleDays يوم بالتساوي تقريبًا بعدد الآيات، بنفس ترتيب المصحف من آخره
// (الطلاب غالبًا بيبدأوا من جزء عم). السورة الطويلة ممكن تتقسم على أكتر من يوم.
function reviewSchedule(surahs, cycleDays) {
  const items = surahs.filter((s) => s.memorized > 0).sort((a, b) => b.surah - a.surah);
  const total = items.reduce((sum, s) => sum + s.memorized, 0);
  if (!total) return { total: 0, perDay: 0, days: [] };
  const n = Math.max(1, Math.min(cycleDays, total));
  const perDay = Math.ceil(total / n);
  const days = Array.from({ length: n }, () => []);
  let d = 0; let used = 0;
  for (const s of items) {
    let left = s.memorized; let from = 1;
    while (left > 0) {
      if (used >= perDay && d < n - 1) { d += 1; used = 0; }
      const take = d === n - 1 ? left : Math.min(left, perDay - used);
      days[d].push({ surah: s.surah, name: s.name, ayahs: take, part: take < s.memorized ? { from, to: from + take - 1 } : null });
      left -= take; from += take; used += take;
    }
  }
  return { total, perDay, days: days.filter((x) => x.length) };
}

// يوم الدورة النهارده: بيتحسب من تاريخ ثابت علشان يفضل ماشي حتى لو الخطة اتعدلت
function todayIndex(today, length, anchor = "2026-01-01") {
  if (!length) return 0;
  const k = daysBetween(anchor, today);
  return ((k % length) + length) % length;
}

// سور محفوظة آخر مراجعة ليها أقدم من ضعف الدورة (أو ماتراجعتش خالص)
function staleSurahs(surahs, cycleDays, today) {
  const limit = cycleDays * 2;
  return surahs
    .filter((s) => s.memorized > 0 && (!s.lastReview || daysBetween(s.lastReview, today) > limit))
    .map((s) => ({ surah: s.surah, name: s.name, lastReview: s.lastReview, days: s.lastReview ? daysBetween(s.lastReview, today) : null }))
    .sort((a, b) => (b.days ?? 1e9) - (a.days ?? 1e9))
    .slice(0, 10);
}

// توقع الوصول للهدف: الباقي ÷ (آيات الجلسة × جلسات الأسبوع)
function projection({ memorizedAyahs, goalJuz, sessionAyahs, weekDays, today, targetDay }) {
  if (!goalJuz || !sessionAyahs || !weekDays?.length) return null;
  const goalAyahs = Math.round(goalJuz * AYAHS_PER_JUZ);
  const remaining = Math.max(0, goalAyahs - memorizedAyahs);
  const sessions = Math.ceil(remaining / sessionAyahs);
  let day = today; let left = sessions;
  for (let guard = 0; left > 0 && guard < 3660; guard += 1) { day = addDays(day, 1); if (weekDays.includes(weekdayOf(day))) left -= 1; }
  const out = { goalAyahs, remaining, sessions, finishDay: remaining ? day : today };
  if (targetDay) {
    let available = 0;
    for (let d = addDays(today, 1), g = 0; d <= targetDay && g < 3660; d = addDays(d, 1), g += 1) if (weekDays.includes(weekdayOf(d))) available += 1;
    out.targetDay = targetDay;
    out.onTrack = out.finishDay <= targetDay;
    out.neededPerSession = available ? Math.ceil(remaining / available) : null;
  }
  return out;
}

module.exports = { reviewSchedule, todayIndex, staleSurahs, projection, AYAHS_PER_JUZ };
