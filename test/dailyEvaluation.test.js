// تقييم اليوم من 50 (تقييم فرسان الحلقات)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const d = require("../utils/dailyEvaluation");

process.env.CENTER_TIMEZONE = "Africa/Cairo";
const DAY = "2026-12-26";
const at = (time) => d.dateAtLocalTime(DAY, time);

const full = (overrides = {}) => ({
  attendance: "present",
  arrivedAt: at("16:00"),
  memorization: { surah: 78, fromAyah: 1, toAyah: 10, grade: "excellent" },
  review: { surah: 79, fromAyah: 1, toAyah: 10, grade: "very_good" },
  farReview: { surah: 80, fromAyah: 1, toAyah: 10, grade: "weak" },
  evaluation: { behavior: 5, attention: 4, listening: 3, bag: 5, behaviorNote: "ممتاز" },
  ...overrides,
});

test("items add up to 50", () => {
  assert.equal(d.ITEMS.reduce((sum, item) => sum + item.max, 0), 50);
});

test("memorization grades map to 5..1", () => {
  assert.deepEqual(d.GRADE_POINTS, { excellent: 5, very_good: 4, good: 3, weak: 2, repeat: 1 });
});

test("punctuality: up to 5 min grace 5, up to 15 min 3, under 30 min 1, 30+ 0", () => {
  assert.equal(d.punctualityPoints(-10), 5);
  assert.equal(d.punctualityPoints(0), 5);
  assert.equal(d.punctualityPoints(5), 5);
  assert.equal(d.punctualityPoints(6), 4);
  assert.equal(d.punctualityPoints(15), 4);
  assert.equal(d.punctualityPoints(16), 2);
  assert.equal(d.punctualityPoints(29), 2);
  assert.equal(d.punctualityPoints(30), 0);
  assert.equal(d.punctualityPoints(null), null);
});

test("arrival times are read in the center time zone", () => {
  assert.equal(d.localTimeOf(at("16:10")), "16:10");
  assert.equal(d.minutesLateOf(at("16:10"), "16:00"), 10);
  assert.equal(d.minutesLateOf(at("15:45"), "16:00"), -15);
  assert.throws(() => d.dateAtLocalTime(DAY, "25:00"), /وقت الوصول/);
});

test("fajr: approved entry scores by prayer place, otherwise 0", () => {
  const score = (fajr) => d.computeDaily(full(), { startTime: "16:00", fajr }).items.find((i) => i.key === "fajr").points;
  assert.equal(score({ status: "approved", place: "mosque_jamaah" }), 10);
  assert.equal(score({ status: "approved", place: "home_jamaah" }), 8);
  assert.equal(score({ status: "approved", place: "home_ontime" }), 5);
  assert.equal(score({ status: "approved", place: "after_time" }), 3);
  assert.equal(score({ status: "pending", place: "mosque_jamaah" }), 0);
  assert.equal(score(undefined), 0);
});

test("full record totals correctly and is complete", () => {
  const r = d.computeDaily(full(), { startTime: "16:00", fajr: { status: "approved", place: "mosque_jamaah" } });
  // 5+4+2 حفظ + 10 فجر + 5 تبكير + 5+4+3+5
  assert.equal(r.total, 43);
  assert.equal(r.max, 50);
  assert.equal(r.complete, true);
  assert.deepEqual(d.missingForCompletion(r), []);
  assert.equal(r.behaviorNote, "ممتاز");
});

test("missing teacher items block completion; fajr never does", () => {
  const r = d.computeDaily(full({ evaluation: { behavior: 4 }, farReview: undefined, arrivedAt: undefined }), { startTime: "16:00" });
  assert.equal(r.complete, false);
  assert.deepEqual(d.missingForCompletion(r).sort(), ["attention", "bag", "listening", "punctuality"].sort());
});

test("recitation sections are optional; an opened section still needs its grade", () => {
  const base = { startTime: "16:00" };
  const none = d.computeDaily(full({ memorization: undefined, review: undefined }), base);
  assert.deepEqual(d.missingForCompletion(none), []);
  const opened = d.computeDaily(full({ farReview: { surah: 2, fromAyah: 1, toAyah: 5 } }), base);
  assert.deepEqual(d.missingForCompletion(opened), ["farReview"]);
});

test("halaqa without start time: arrival is enough to complete", () => {
  const r = d.computeDaily(full(), {});
  assert.equal(r.items.find((i) => i.key === "punctuality").points, null);
  assert.deepEqual(d.missingForCompletion(r), []);
});

test("absent students have no daily evaluation", () => {
  assert.equal(d.computeDaily({ attendance: "absent" }), null);
  assert.equal(d.computeDaily({ attendance: "excused" }), null);
});

test("completion rule: required only when the new screens ask for it, unless forced by env", () => {
  const saved = process.env.DAILY_EVALUATION_REQUIRED;
  delete process.env.DAILY_EVALUATION_REQUIRED;
  assert.equal(d.completionRequired(true), true);
  assert.equal(d.completionRequired(undefined), false);
  assert.equal(d.completionRequired("true"), false);
  process.env.DAILY_EVALUATION_REQUIRED = "true";
  assert.equal(d.completionRequired(undefined), true);
  process.env.DAILY_EVALUATION_REQUIRED = "false";
  assert.equal(d.completionRequired(true), false);
  if (saved === undefined) delete process.env.DAILY_EVALUATION_REQUIRED; else process.env.DAILY_EVALUATION_REQUIRED = saved;
});

test("teacher ratings are validated", () => {
  assert.deepEqual(d.parseEvaluation({ behavior: "4", attention: 0, bag: 5 }), { behavior: 4, attention: 0, bag: 5 });
  assert.throws(() => d.parseEvaluation({ behavior: 6 }), /0 إلى 5/);
  assert.throws(() => d.parseEvaluation({ attention: 2.5 }), /0 إلى 5/);
  assert.throws(() => d.parseEvaluation({ bag: 3 }), /الحقيبة/);
  assert.throws(() => d.parseEvaluation({ behaviorNote: "x".repeat(301) }), /300/);
  assert.equal(d.parseEvaluation(null), null);
  assert.equal(d.parseEvaluation(undefined), undefined);
});
