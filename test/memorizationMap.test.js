const test = require("node:test");
const assert = require("node:assert/strict");
const { buildMemorizationMap, TOTAL_AYAHS } = require("../utils/memorizationMap");

test("the mushaf has 6236 ayahs and 30 juz totals add up", () => {
  const map = buildMemorizationMap([]);
  assert.equal(TOTAL_AYAHS, 6236);
  assert.equal(map.juzs.length, 30);
  assert.equal(map.juzs.reduce((s, j) => s + j.total, 0), 6236);
  assert.equal(map.memorizedAyahs, 0);
});

test("overlapping portions count each ayah once and repeats are ignored", () => {
  const map = buildMemorizationMap([
    { day: "2026-12-01", memorization: { surah: 78, fromAyah: 1, toAyah: 20, grade: "good" } },
    { day: "2026-12-02", memorization: { surah: 78, fromAyah: 15, toAyah: 40, grade: "excellent" } },
    { day: "2026-12-03", memorization: { surah: 79, fromAyah: 1, toAyah: 10, grade: "repeat" } },
    { day: "2026-12-04", review: { surah: 78, fromAyah: 1, toAyah: 40, grade: "good" } },
  ]);
  const naba = map.surahs[77];
  assert.equal(naba.memorized, 40);
  assert.equal(naba.total, 40);
  assert.equal(naba.lastMemorized, "2026-12-02");
  assert.equal(naba.lastReview, "2026-12-04");
  assert.equal(map.surahs[78].memorized, 0);
  assert.equal(map.completeSurahs, 1);
  assert.equal(map.memorizedAyahs, 40);
  assert.equal(map.juzs[29].memorized, 40);
});
