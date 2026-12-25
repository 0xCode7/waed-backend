// خريطة حفظ الطالب: لكل سورة ولكل جزء، قد إيه اتحفظ (آيات مميزة من مقاطع الحفظ) وآخر مراجعة.
// المقاطع اللي تقييمها «يحتاج إعادة» مابتتحسبش في الحفظ.
const { SURAHS, surahName, ayahCount } = require("./quran");
const { JUZ_STARTS, juzOf, portionKeys } = require("./achievements");

const TOTAL_AYAHS = SURAHS.reduce((sum, [, n]) => sum + n, 0);
// المقطع من غير "يحتاج إعادة" للمراجعة برضه بيتحسب مراجعة
const reviewKeys = (portion) => (portion?.surah ? portionKeys({ ...portion, grade: portion.grade === "repeat" ? "good" : portion.grade }) : []);

// records: [{ day, memorization, review, farReview }]
function buildMemorizationMap(records) {
  const memorized = new Set();
  const lastMemorized = new Map(); // surah → day
  const lastReview = new Map(); // surah → day
  for (const r of records) {
    for (const key of portionKeys(r.memorization)) memorized.add(key);
    if (r.memorization?.surah && r.memorization.grade !== "repeat") {
      const s = r.memorization.surah;
      if (!lastMemorized.has(s) || r.day > lastMemorized.get(s)) lastMemorized.set(s, r.day);
    }
    for (const portion of [r.review, r.farReview]) {
      if (!reviewKeys(portion).length) continue;
      const s = portion.surah;
      if (!lastReview.has(s) || r.day > lastReview.get(s)) lastReview.set(s, r.day);
    }
  }
  const surahCount = new Map();
  const juzCount = new Map();
  for (const key of memorized) {
    const [s, a] = key.split(":").map(Number);
    surahCount.set(s, (surahCount.get(s) || 0) + 1);
    const j = juzOf(s, a);
    juzCount.set(j, (juzCount.get(j) || 0) + 1);
  }
  const surahs = SURAHS.map(([name, total], i) => {
    const surah = i + 1, done = surahCount.get(surah) || 0;
    return { surah, name, total, memorized: done, juz: juzOf(surah, 1), juzEnd: juzOf(surah, total), lastMemorized: lastMemorized.get(surah) || null, lastReview: lastReview.get(surah) || null };
  });
  const juzTotals = new Map();
  for (const s of surahs) for (let a = 1; a <= s.total; a += 1) { const j = juzOf(s.surah, a); juzTotals.set(j, (juzTotals.get(j) || 0) + 1); }
  const juzs = JUZ_STARTS.map((_, i) => ({ juz: i + 1, total: juzTotals.get(i + 1) || 0, memorized: juzCount.get(i + 1) || 0 }));
  return {
    totalAyahs: TOTAL_AYAHS,
    memorizedAyahs: memorized.size,
    completeSurahs: surahs.filter((s) => s.memorized === s.total).length,
    completeJuzs: juzs.filter((j) => j.memorized === j.total).length,
    surahs,
    juzs,
  };
}

module.exports = { buildMemorizationMap, TOTAL_AYAHS, surahName, ayahCount };
