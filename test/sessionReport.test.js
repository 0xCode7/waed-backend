// تقرير الجلسة للغرفة، ومشاركة ولي الأمر، و«أول الحاضرين» — الدوال النقية
const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.CENTER_TIMEZONE = "Africa/Cairo";
const d = require("../utils/dailyEvaluation");
const { shareSnapshot } = require("../utils/sessionReport");
const { eligible, clockLabel } = require("../utils/firstAttendeesPost");

const DAY = "2026-12-26";
const at = (time) => d.dateAtLocalTime(DAY, time);

test("parent share: nothing unless the teacher chose to send", () => {
  const record = { evaluation: { behavior: 3, behaviorNote: "كثير الكلام" } };
  assert.equal(shareSnapshot(record, null), null);
});

test("parent share: behavior note only when flagged and present", () => {
  assert.equal(shareSnapshot({ shareBehavior: true, evaluation: { behavior: 3 } }, null), null);
  const snap = shareSnapshot({ shareBehavior: true, evaluation: { behavior: 3, behaviorNote: "كثير الكلام" } }, null);
  assert.deepEqual(snap.behavior, { points: 3, note: "كثير الكلام" });
  assert.equal(snap.report, undefined);
});

test("parent share: full report carries item points and total only", () => {
  const record = {
    attendance: "present", arrivedAt: at("16:03"), shareReport: true,
    memorization: { grade: "excellent" }, review: { grade: "good" }, farReview: { grade: "weak" },
    evaluation: { behavior: 5, attention: 5, listening: 4, bag: 5, behaviorNote: "داخلية" },
  };
  const result = d.computeDaily(record, { startTime: "16:00" });
  const snap = shareSnapshot(record, result);
  assert.equal(snap.report.total, result.total);
  assert.equal(snap.report.items.length, 9);
  assert.equal(snap.behavior, undefined, "behavior note is not shared unless flagged");
  assert.equal(JSON.stringify(snap).includes("داخلية"), false);
});

test("first attendees: arrived before or up to 5 minutes after start, sorted by arrival", () => {
  const records = [
    { student: "a", attendance: "present", arrivedAt: at("16:05") },
    { student: "b", attendance: "present", arrivedAt: at("15:50") },
    { student: "c", attendance: "late", arrivedAt: at("16:06") },
    { student: "d", attendance: "absent", arrivedAt: at("15:40") },
    { student: "e", attendance: "present" },
  ];
  assert.deepEqual(eligible(records, { day: DAY, startTime: "16:00" }).map((r) => r.student), ["b", "a"]);
  assert.deepEqual(eligible(records, { day: DAY, startTime: null }), []);
});

test("first attendees: arrivals from another day are ignored", () => {
  const records = [{ student: "a", attendance: "present", arrivedAt: d.dateAtLocalTime("2026-12-25", "15:55") }];
  assert.deepEqual(eligible(records, { day: DAY, startTime: "16:00" }), []);
});

test("first attendees: arrival time label in center time (12-hour, Arabic AM/PM)", () => {
  // القاهرة UTC+2 في ديسمبر
  assert.equal(clockLabel(new Date("2026-12-23T12:41:00Z")), "2:41 م");
  assert.equal(clockLabel(new Date("2026-12-23T07:05:00Z")), "9:05 ص");
  assert.equal(clockLabel(new Date("2026-12-23T10:00:00Z")), "12:00 م");
});
