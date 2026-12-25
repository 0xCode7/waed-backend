const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../utils/studentPlan");

const surahs = [
  { surah: 1, name: "الفاتحة", memorized: 7, lastReview: "2026-12-20" },
  { surah: 112, name: "الإخلاص", memorized: 4, lastReview: null },
  { surah: 113, name: "الفلق", memorized: 5, lastReview: "2026-11-01" },
  { surah: 114, name: "الناس", memorized: 6, lastReview: "2026-12-24" },
  { surah: 2, name: "البقرة", memorized: 0, lastReview: null },
];

test("جدول المراجعة بيغطي كل المحفوظ من غير تكرار", () => {
  const r = P.reviewSchedule(surahs, 3);
  assert.equal(r.total, 22);
  assert.equal(r.days.length, 3);
  const sum = r.days.flat().reduce((s, x) => s + x.ayahs, 0);
  assert.equal(sum, 22);
  assert.equal(r.days[0][0].surah, 114); // من آخر المصحف
  assert.equal(P.reviewSchedule([], 7).days.length, 0);
});

test("السورة الطويلة بتتقسم بمدى آيات", () => {
  const r = P.reviewSchedule([{ surah: 2, name: "البقرة", memorized: 100 }], 4);
  assert.equal(r.days.length, 4);
  assert.deepEqual(r.days[1][0].part, { from: 26, to: 50 });
});

test("يوم الدورة ثابت ودوّار", () => {
  assert.equal(P.todayIndex("2026-01-01", 7), 0);
  assert.equal(P.todayIndex("2026-01-09", 7), 1);
  assert.equal(P.todayIndex("2025-12-31", 7), 6);
});

test("السور المتأخرة في المراجعة", () => {
  const stale = P.staleSurahs(surahs, 14, "2026-12-25").map((s) => s.surah);
  assert.deepEqual(stale, [112, 113]);
});

test("توقع الوصول للهدف", () => {
  const p = P.projection({ memorizedAyahs: 0, goalJuz: 1, sessionAyahs: 10, weekDays: [0, 3], today: "2026-12-25", targetDay: "2027-01-31" });
  assert.equal(p.goalAyahs, 208);
  assert.equal(p.sessions, 21);
  assert.equal(p.onTrack, false);
  assert.ok(p.neededPerSession > 10);
  assert.equal(P.projection({ memorizedAyahs: 0, goalJuz: 1, sessionAyahs: null, weekDays: [0], today: "2026-12-25" }), null);
});
