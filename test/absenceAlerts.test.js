const { test } = require("node:test");
const assert = require("node:assert/strict");
const a = require("../utils/absenceAlerts");

const h = (...list) => list.map(([day, attendance]) => ({ day, attendance }));

test("first absence is a gentle message", () => {
  const level = a.absenceLevel(h(["2026-12-25", "absent"], ["2026-12-23", "present"]), "2026-12-25");
  assert.equal(level.level, "once");
  const msg = a.parentMessage(level, { name: "أحمد", girl: false, day: "2026-12-25" });
  assert.match(msg.title, /افتقدنا أحمد/);
});

test("two in a row; excused does not break the streak", () => {
  const level = a.absenceLevel(h(["2026-12-25", "absent"], ["2026-12-23", "excused"], ["2026-12-10", "absent"], ["2026-12-08", "present"]), "2026-12-25");
  assert.equal(level.level, "consecutive");
  assert.equal(level.streak, 2);
  assert.match(a.parentMessage(level, { name: "مريم", girl: true, day: "2026-12-25" }).title, /حلقتين ورا بعض/);
});

test("three in a week or in the month is frequent", () => {
  const week = a.absenceLevel(h(["2026-12-25", "absent"], ["2026-12-23", "present"], ["2026-12-22", "absent"], ["2026-12-20", "absent"]), "2026-12-25");
  assert.equal(week.level, "frequent");
  assert.equal(week.week, 3);
  const month = a.absenceLevel(h(["2026-12-25", "absent"], ["2026-12-15", "present"], ["2026-12-10", "absent"], ["2026-12-02", "absent"], ["2026-11-30", "absent"]), "2026-12-25");
  assert.equal(month.level, "frequent");
  assert.equal(month.month, 3);
});

test("future sessions are ignored", () => {
  assert.equal(a.absenceLevel(h(["2026-12-27", "absent"], ["2026-12-25", "absent"]), "2026-12-25").level, "once");
});

test("admin summary flags repeated absence", () => {
  const s = a.adminSummary([{ name: "أحمد", level: "consecutive", streak: 2, week: 2, month: 2 }, { name: "علي", level: "once", streak: 1, week: 1, month: 1 }], { halaqa: "أبو بكر", day: "2026-12-25" });
  assert.match(s.title, /⚠️/);
  assert.match(s.body, /غياب متتالي: أحمد/);
});
