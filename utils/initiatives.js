// منطق المبادرات (دوال نقية قابلة للاختبار): الوقت المحلي ونافذة التسجيل والنقاط والاستمرارية والترتيب.
const DAY_MS = 24 * 60 * 60 * 1000;
const toMinutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

// اليوم والدقيقة المحليان بتوقيت المبادرة لوقت معيّن (وقت الخادم)
function localParts(date, timeZone = "Africa/Cairo") {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type).value;
  const hour = Number(get("hour")) % 24;
  return { day: `${get("year")}-${get("month")}-${get("day")}`, minutes: hour * 60 + Number(get("minute")) };
}

const addDays = (day, n) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (a, b) => Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / DAY_MS);

// اللحظة (UTC) المقابلة لوقت محلي في يوم معيّن بتوقيت المبادرة
function instantOf(day, hhmm, timeZone) {
  const guess = new Date(`${day}T${hhmm}:00Z`);
  // فرق التوقيت لتلك اللحظة (مرتين لتجاوز حدود التوقيت الصيفي)
  let result = guess;
  for (let i = 0; i < 2; i += 1) {
    const p = localParts(result, timeZone);
    const shownAsUtc = new Date(`${p.day}T${String(Math.floor(p.minutes / 60)).padStart(2, "0")}:${String(p.minutes % 60).padStart(2, "0")}:00Z`);
    result = new Date(result.getTime() - (shownAsUtc - guess));
  }
  return result;
}

// حالة التسجيل الآن: open / not_started / before_window / closed_today / ended / inactive
function windowState(initiative, now) {
  const tz = initiative.timezone || "Africa/Cairo";
  const { day, minutes } = localParts(now, tz);
  const opens = toMinutes(initiative.window?.opensAt || "00:00");
  const closes = toMinutes(initiative.window?.closesAt || "06:00");
  const base = { day, serverNow: now.toISOString(), opensAt: initiative.window?.opensAt, closesAt: initiative.window?.closesAt, timezone: tz };
  const closesAtInstant = instantOf(day, initiative.window?.closesAt || "06:00", tz).toISOString();
  const opensAtInstant = instantOf(day, initiative.window?.opensAt || "00:00", tz).toISOString();
  if (initiative.status !== "active") return { ...base, state: "inactive", open: false };
  if (day < initiative.startDay) return { ...base, state: "not_started", open: false };
  if (day > initiative.endDay) return { ...base, state: "ended", open: false };
  if (minutes < opens) return { ...base, state: "before_window", open: false, opensAtInstant };
  if (minutes >= closes) return { ...base, state: "closed_today", open: false };
  return { ...base, state: "open", open: true, closesAtInstant };
}

// النقاط: لكل يوم معتمد perDay + مكافأة كل N أيام متتالية (إن ضبطتها الإدارة)
function scoreDays(days, points = {}) {
  const sorted = [...new Set(days)].sort();
  const perDay = points.perDay ?? 1;
  const every = points.streakBonus?.every || 0;
  const bonus = points.streakBonus?.bonus || 0;
  let total = 0;
  let run = 0;
  let longest = 0;
  sorted.forEach((day, index) => {
    run = index > 0 && daysBetween(sorted[index - 1], day) === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    total += perDay;
    if (every > 0 && run % every === 0) total += bonus;
  });
  return { points: total, days: sorted.length, longestStreak: longest };
}

// الاستمرارية الحالية: أيام معتمدة متتالية تنتهي في آخر يوم منقضٍ (أو اليوم لو شارك فيه)
function currentStreak(days, lastElapsedDay, todayDay) {
  const set = new Set(days);
  let cursor = set.has(todayDay) ? todayDay : lastElapsedDay;
  let count = 0;
  while (cursor && set.has(cursor)) { count += 1; cursor = addDays(cursor, -1); }
  return count;
}

// "عمر أحمد علي" → "عمر أ."
function shortName(fullName) {
  const parts = String(fullName || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] || "";
  return `${parts[0]} ${parts[1][0]}.`;
}

function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let distance = 0;
  for (let i = 0; i < a.length; i += 1) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { distance += x & 1; x >>= 1; }
  }
  return distance;
}

// نطاق الترتيب: week = آخر 7 أيام، month = الشهر الحالي، all = كامل المبادرة — مقصوص بحدود المبادرة واليوم
function rangeOf(initiative, range, todayDay) {
  const end = initiative.endDay < todayDay ? initiative.endDay : todayDay;
  let from = initiative.startDay;
  if (range === "week") from = addDays(todayDay, -6);
  else if (range === "month") from = `${todayDay.slice(0, 8)}01`;
  if (from < initiative.startDay) from = initiative.startDay;
  return { from, to: end };
}

// الأيام المؤهلة المنقضية في النطاق: اليوم الحالي يُحتسب فقط بعد إغلاق نافذته (حتى لا تنخفض النسبة أثناء اليوم)
function elapsedDays({ from, to }, todayDay, windowClosedToday) {
  if (from > to) return [];
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (d < todayDay || (d === todayDay && windowClosedToday)) out.push(d);
  }
  return out;
}

/**
 * ترتيب الطلاب (المشاركين فقط) — قواعد التعادل بالترتيب:
 * النقاط ← الاستمرارية الحالية الأطول ← متوسط وقت الإرسال الأبكر ← الاسم أبجديًا.
 * rows: [{ student, name, days:[...], minutes:[...] }]
 */
function rankStudents(rows, { points, lastElapsedDay, todayDay }) {
  return rows
    .filter((row) => row.days.length)
    .map((row) => {
      const score = scoreDays(row.days, points);
      const avg = row.minutes.length ? row.minutes.reduce((a, b) => a + b, 0) / row.minutes.length : 1440;
      return { ...row, points: score.points, approvedDays: score.days, streak: currentStreak(row.days, lastElapsedDay, todayDay), avgMinutes: Math.round(avg) };
    })
    .sort((a, b) => b.points - a.points || b.streak - a.streak || a.avgMinutes - b.avgMinutes || a.name.localeCompare(b.name, "ar"))
    .map((row, index) => ({ ...row, rank: index + 1 }));
}

/**
 * ترتيب الحلقات بنسبة المشاركة العادلة = المشاركات المعتمدة ÷ (الطلاب المؤهلون × الأيام المنقضية).
 * التعادل: النسبة ← عدد المشاركات ← الاسم.
 */
function rankHalaqas(groups, elapsedCount) {
  return groups
    .map((g) => {
      const possible = g.eligible * elapsedCount;
      const rate = possible ? g.approved / possible : 0;
      return { ...g, possible, rate: Math.round(rate * 1000) / 10 };
    })
    .sort((a, b) => b.rate - a.rate || b.approved - a.approved || a.name.localeCompare(b.name, "ar"))
    .map((g, index) => ({ ...g, rank: index + 1 }));
}

module.exports = {
  toMinutes, localParts, addDays, daysBetween, instantOf, windowState, scoreDays, currentStreak, shortName, hamming,
  rangeOf, elapsedDays, rankStudents, rankHalaqas,
};
