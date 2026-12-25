// إنجازات الحفظ اللي بتظهر في تقرير الحلقة («مبارك الختم»):
// - ختم سورة: مقطع الحفظ وصل لآخر آية في سورة طويلة (MIN_SURAH_AYAHS آية أو أكتر)، أو غطّاها كلها.
// - ختم جزء: بالمقطع ده بقت كل آيات الجزء محفوظة في سجل الطالب، وقبله ماكانتش (يشتغل للحفظ من الأول أو من الآخر).
// المقاطع اللي تقييمها «يحتاج إعادة» مابتتحسبش.
const { surahName, ayahCount } = require("./quran");

const MIN_SURAH_AYAHS = 20;
// بداية كل جزء [سورة، آية] (مصحف المدينة)
const JUZ_STARTS = [[1, 1], [2, 142], [2, 253], [3, 93], [4, 24], [4, 148], [5, 82], [6, 111], [7, 88], [8, 41],
  [9, 93], [11, 6], [12, 53], [15, 1], [17, 1], [18, 75], [21, 1], [23, 1], [25, 21], [27, 56],
  [29, 46], [33, 31], [36, 28], [39, 32], [41, 47], [46, 1], [51, 31], [58, 1], [67, 1], [78, 1]];
const JUZ_NAMES = ["الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن", "التاسع", "العاشر",
  "الحادي عشر", "الثاني عشر", "الثالث عشر", "الرابع عشر", "الخامس عشر", "السادس عشر", "السابع عشر", "الثامن عشر", "التاسع عشر", "العشرين",
  "الحادي والعشرين", "الثاني والعشرين", "الثالث والعشرين", "الرابع والعشرين", "الخامس والعشرين", "السادس والعشرين", "السابع والعشرين", "الثامن والعشرين", "التاسع والعشرين", "الثلاثين"];
const SPECIAL_JUZ = { 30: "جزء عمّ", 29: "جزء تبارك", 28: "جزء قد سمع" };

const before = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
// رقم الجزء لآية
function juzOf(surah, ayah = 1) {
  let juz = 1;
  for (let i = 0; i < JUZ_STARTS.length; i += 1) if (!before([surah, ayah], JUZ_STARTS[i])) juz = i + 1;
  return juz;
}
// كل آيات الجزء كـ"سورة:آية"
function juzAyahs(juz) {
  const [s0, a0] = JUZ_STARTS[juz - 1];
  const end = JUZ_STARTS[juz] || [115, 1];
  const out = [];
  for (let s = s0, a = a0; before([s, a], end);) {
    out.push(`${s}:${a}`);
    if (a >= ayahCount(s)) { s += 1; a = 1; } else a += 1;
  }
  return out;
}
const counted = (portion) => Boolean(portion?.surah) && portion.grade !== "repeat";
// آيات المقطع (المقطع من غير آيات = السورة كلها)
function portionKeys(portion) {
  if (!counted(portion)) return [];
  const last = ayahCount(portion.surah);
  const from = Math.max(1, portion.fromAyah || 1), to = Math.min(last, portion.toAyah || last);
  const out = [];
  for (let a = from; a <= to; a += 1) out.push(`${portion.surah}:${a}`);
  return out;
}
const juzTitle = (juz) => (SPECIAL_JUZ[juz] ? `ختم ${SPECIAL_JUZ[juz]}` : `ختم الجزء ${JUZ_NAMES[juz - 1]}`);

// ختم سورة من المقطع نفسه (دالة نقية)
function surahAchievement(portion) {
  if (!counted(portion)) return null;
  const count = ayahCount(portion.surah);
  if (count < MIN_SURAH_AYAHS) return null;
  const whole = !portion.fromAyah && !portion.toAyah;
  if (!whole && portion.toAyah !== count) return null;
  return { type: "surah", surah: portion.surah, title: `ختم سورة ${surahName(portion.surah)}` };
}

// الأجزاء اللي اكتملت بالمقطع ده (history: مقاطع الحفظ القديمة للطالب من غير الجلسة دي)
function juzAchievements(portion, history) {
  const now = portionKeys(portion);
  if (!now.length) return [];
  const old = new Set(history.flatMap(portionKeys));
  const juzs = [...new Set(now.map((key) => { const [s, a] = key.split(":").map(Number); return juzOf(s, a); }))];
  return juzs.filter((juz) => {
    const all = juzAyahs(juz), withNow = new Set([...old, ...now]);
    return all.every((key) => withNow.has(key)) && !all.every((key) => old.has(key));
  }).map((juz) => ({ type: "juz", juz, title: juzTitle(juz) }));
}

// إنجازات طالب في جلسة: الجزء الأول (أهم) وبعده السورة لو مش هي نفسها آخر الجزء
function achievementsFor(portion, history) {
  const juz = juzAchievements(portion, history);
  const surah = surahAchievement(portion);
  return juz.length ? juz : (surah ? [surah] : []);
}

module.exports = { MIN_SURAH_AYAHS, JUZ_STARTS, juzOf, juzAyahs, portionKeys, surahAchievement, juzAchievements, achievementsFor, juzTitle };
