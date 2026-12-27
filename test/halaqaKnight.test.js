const { test } = require("node:test");
const assert = require("node:assert/strict");
const k = require("../utils/halaqaKnight");

const row = (student, total, attendance = "present") => ({ student, total, attendance });

test("suggests the top total among attendees", () => {
  assert.deepEqual(k.suggestKnights([row("a", 41), row("b", 45), row("c", 50, "absent")]), ["b"]);
});

test("ties give all tied students", () => {
  assert.deepEqual(k.suggestKnights([row("a", 45), row("b", 45), row("c", 30)]), ["a", "b"]);
});

test("nobody under the minimum score", () => {
  assert.deepEqual(k.suggestKnights([row("a", 44), row("b", 40)], 45), []);
  assert.deepEqual(k.suggestKnights([row("a", 45), row("b", 40)], 45), ["a"]);
});

test("no scores or zero totals give no suggestion", () => {
  assert.deepEqual(k.suggestKnights([row("a", null), row("b", 0)]), []);
});

test("more than the limit tied means the teacher picks", () => {
  const rows = ["a", "b", "c", "d", "e", "f"].map((id) => row(id, 40));
  assert.deepEqual(k.suggestKnights(rows), []);
});

test("min score validation", () => {
  assert.equal(k.parseMinScore(""), null);
  assert.equal(k.parseMinScore(45), 45);
  assert.throws(() => k.parseMinScore(51));
  assert.throws(() => k.parseMinScore(0));
  assert.throws(() => k.parseMinScore(4.5));
});

test("confirmed choice overrides the computed knights; skipped means none", () => {
  const fallback = () => ["x"];
  assert.deepEqual(k.effectiveKnights({ knight: { status: "confirmed", students: ["y"] } }, [], fallback), ["y"]);
  assert.deepEqual(k.effectiveKnights({ knight: { status: "skipped" } }, [], fallback), []);
  assert.deepEqual(k.effectiveKnights({}, [], fallback), ["x"]);
});

test("a student with only automatic points is not rated yet", () => {
  const daily = (keys) => ({ total: 5, items: ["memorization", "behavior", "punctuality", "fajr"].map((key) => ({ key, missing: !keys.includes(key) })) });
  assert.equal(k.ratedTotal(daily(["punctuality", "fajr"])), null);
  assert.equal(k.ratedTotal(daily(["punctuality", "fajr", "behavior"])), 5);
  assert.equal(k.ratedTotal(null), null);
});
