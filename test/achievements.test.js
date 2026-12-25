const test = require("node:test");
const assert = require("node:assert/strict");
const { juzOf, juzAyahs, surahAchievement, juzAchievements, achievementsFor } = require("../utils/achievements");

test("juzOf maps ayahs to their juz", () => {
  assert.equal(juzOf(1, 1), 1);
  assert.equal(juzOf(2, 141), 1);
  assert.equal(juzOf(2, 142), 2);
  assert.equal(juzOf(78, 1), 30);
  assert.equal(juzOf(114, 6), 30);
  assert.equal(juzOf(67, 30), 29);
});

test("juz 30 has 564 ayahs and the first juz 148", () => {
  assert.equal(juzAyahs(30).length, 564);
  assert.equal(juzAyahs(1).length, 148);
});

test("surah completion needs the last ayah of a long surah", () => {
  assert.equal(surahAchievement({ surah: 2, fromAyah: 280, toAyah: 286, grade: "excellent" }).title, "ختم سورة البقرة");
  assert.equal(surahAchievement({ surah: 2, fromAyah: 270, toAyah: 279, grade: "excellent" }), null);
  assert.equal(surahAchievement({ surah: 112, fromAyah: 1, toAyah: 4, grade: "excellent" }), null); // قصيرة
  assert.equal(surahAchievement({ surah: 2, fromAyah: 280, toAyah: 286, grade: "repeat" }), null);
  assert.equal(surahAchievement({ surah: 78, grade: "good" }).title, "ختم سورة النبأ");
});

test("juz completion works from the end of the mushaf (juz amma backwards)", () => {
  // كل جزء عمّ محفوظ ماعدا النبأ، والجلسة دي النبأ كلها
  const history = [];
  for (let s = 79; s <= 114; s += 1) history.push({ surah: s, grade: "good" });
  const got = juzAchievements({ surah: 78, fromAyah: 1, toAyah: 40, grade: "excellent" }, history);
  assert.deepEqual(got.map((a) => a.title), ["ختم جزء عمّ"]);
  // نفس المقطع تاني بعد ما الجزء اكتمل: مايتحسبش تاني
  assert.deepEqual(juzAchievements({ surah: 78, fromAyah: 1, toAyah: 40 }, [...history, { surah: 78 }]), []);
});

test("juz completion is preferred over the surah inside it", () => {
  const history = [];
  for (let s = 67; s <= 76; s += 1) history.push({ surah: s, grade: "good" });
  history.push({ surah: 77, fromAyah: 1, toAyah: 30 });
  const got = achievementsFor({ surah: 77, fromAyah: 31, toAyah: 50, grade: "very_good" }, history);
  assert.deepEqual(got.map((a) => a.title), ["ختم جزء تبارك"]);
});

test("a repeat grade in history leaves the juz incomplete", () => {
  const history = [];
  for (let s = 79; s <= 114; s += 1) history.push({ surah: s, grade: s === 80 ? "repeat" : "good" });
  assert.deepEqual(juzAchievements({ surah: 78, grade: "good" }, history), []);
});
