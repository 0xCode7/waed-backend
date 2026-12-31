const { test } = require("node:test");
const assert = require("node:assert/strict");
const { SURAHS, ayahCount, formatPortion, portionAyahs } = require("../utils/quran");
const { parsePortion, summarizeRecords, summarizeHomework, parseNote } = require("../utils/education");
const { parseDays, effectiveDays, normalizeDays } = require("../utils/schedule");
const { addDays, isValidDay, weekdayOf, parsePeriod, dayOf } = require("../utils/dates");
const { helpers: { continuationOf, nextMeetingDay } } = require("../controllers/sessionController");

test("Quran data: 114 surahs, 6236 ayahs", () => {
  assert.equal(SURAHS.length, 114);
  assert.equal(SURAHS.reduce((sum, [, count]) => sum + count, 0), 6236);
  assert.equal(ayahCount(2), 286);
  assert.equal(ayahCount(115), 0);
  assert.equal(formatPortion({ surah: 67, fromAyah: 1, toAyah: 10 }), "الملك من 1 إلى 10");
  assert.equal(formatPortion({ surah: 112, fromAyah: 3, toAyah: 3 }), "الإخلاص آية 3");
  assert.equal(portionAyahs({ surah: 67, fromAyah: 11, toAyah: 20 }), 10);
});

test("parsePortion validates surah bounds and grades", () => {
  assert.equal(parsePortion(undefined), undefined);
  assert.equal(parsePortion(null), null);
  assert.deepEqual(parsePortion({ surah: "1", fromAyah: "1", toAyah: "7" }), { surah: 1, fromAyah: 1, toAyah: 7 });
  assert.deepEqual(parsePortion({ surah: 112, fromAyah: 2 }), { surah: 112, fromAyah: 2, toAyah: 2 });
  assert.deepEqual(parsePortion({ surah: 1, fromAyah: 1, toAyah: 7, grade: "good", mistakes: 0 }, { graded: true }), { surah: 1, fromAyah: 1, toAyah: 7, grade: "good", mistakes: 0 });
  for (const bad of [{ surah: 0, fromAyah: 1 }, { surah: 1, fromAyah: 0 }, { surah: 1, fromAyah: 1, toAyah: 8 }, { surah: 1, fromAyah: 5, toAyah: 2 }, "الملك", [1]]) {
    assert.throws(() => parsePortion(bad), JSON.stringify(bad));
  }
  assert.throws(() => parsePortion({ surah: 1, fromAyah: 1, grade: "wow" }, { graded: true }));
  assert.throws(() => parsePortion({ surah: 1, fromAyah: 1, mistakes: 100 }, { graded: true }));
  assert.equal(parseNote("  ", 10, "x"), null);
  assert.throws(() => parseNote({ a: 1 }, 10, "x"));
});

test("summarizeRecords counts only what was recorded", () => {
  const empty = summarizeRecords([]);
  assert.equal(empty.attendance.percent, null);
  assert.equal(empty.averageGrade, null);
  const summary = summarizeRecords([
    { attendance: "present", memorization: { surah: 67, fromAyah: 1, toAyah: 10, grade: "excellent", mistakes: 2 }, review: { surah: 78, fromAyah: 1, toAyah: 40, grade: "good" } },
    { attendance: "late", memorization: { surah: 67, fromAyah: 11, toAyah: 20, grade: "very_good", mistakes: 0 } },
    { attendance: "absent" },
    { attendance: "excused" },
  ]);
  assert.equal(summary.attendance.percent, 50);
  assert.equal(summary.memorization.ayahs, 20);
  assert.equal(summary.memorization.surahs, 1);
  assert.equal(summary.review.ayahs, 40);
  assert.equal(summary.averageGrade, 3); // (4 + 2 + 3) / 3
  assert.equal(summary.averageMistakes, 1);
});

test("summarizeHomework: completion uses checked homework only", () => {
  const result = summarizeHomework([
    { status: "done", dueDay: "2026-12-01" },
    { status: "partial", dueDay: "2026-12-02" },
    { status: "not_done", dueDay: "2026-12-03" },
    { status: "pending", dueDay: "2026-12-01" },
    { status: "pending", dueDay: "2026-12-30" },
  ], "2026-12-10");
  assert.equal(result.checked, 3);
  assert.equal(result.completionPercent, 50);
  assert.equal(result.overdue, 1);
  assert.equal(summarizeHomework([], "2026-12-10").completionPercent, null);
});

test("schedule days: structured days win, otherwise parsed from Arabic text", () => {
  assert.deepEqual(parseDays("السبت 4 م، الاثنين 4 م"), [1, 6]);
  assert.deepEqual(parseDays(["الأحد والأربعاء", "الخميس5م"]), [0, 3, 4]);
  assert.deepEqual(parseDays("يوم واحد في الأسبوع"), []);
  assert.deepEqual(effectiveDays({ days: [5, 1], schedule: ["السبت"] }), [1, 5]);
  assert.deepEqual(effectiveDays({ days: [], schedule: ["السبت"] }), [6]);
  assert.equal(normalizeDays([1, 9]), null);
  assert.deepEqual(normalizeDays(["3", 1, 3]), [1, 3]);
});

test("dates and session helpers", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(isValidDay("2026-02-30"), false);
  assert.equal(weekdayOf("2026-12-05"), 6); // السبت
  assert.equal(dayOf(new Date("2026-12-07T23:30:00Z")), "2026-12-08", "Cairo is UTC+2");
  assert.throws(() => parsePeriod({ from: "2026-12-10", to: "2026-12-01" }));
  assert.deepEqual(parsePeriod({ from: "2026-12-01", to: "2026-12-10" }), { from: "2026-12-01", to: "2026-12-10" });
  assert.deepEqual(continuationOf({ surah: 67, fromAyah: 1, toAyah: 10 }), { surah: 67, fromAyah: 11, toAyah: 20 });
  assert.deepEqual(continuationOf({ surah: 67, fromAyah: 21, toAyah: 28 }), { surah: 67, fromAyah: 29, toAyah: 30 });
  assert.equal(continuationOf({ surah: 67, fromAyah: 25, toAyah: 30 }), null);
  assert.equal(nextMeetingDay({ days: [6] }, "2026-12-05"), "2026-12-12");
  assert.equal(nextMeetingDay({ days: [], schedule: [] }, "2026-12-05"), "2026-12-06");
});

test("separate review ranges are parsed, counted and formatted together", () => {
  const { parsePortion } = require("../utils/education");
  const { formatPortion, portionAyahs } = require("../utils/quran");
  const value = { surah: 78, fromAyah: 1, toAyah: 40, extra: [{ surah: 112, fromAyah: 1, toAyah: 4 }, { surah: "" }] };
  const portion = parsePortion(value, { multi: true });
  assert.equal(portion.extra.length, 1);
  assert.equal(portionAyahs(portion), 44);
  assert.ok(formatPortion(portion).includes("، "));
  assert.equal(parsePortion(value).extra, undefined);
});
