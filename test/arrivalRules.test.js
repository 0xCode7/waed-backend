const { test } = require("node:test");
const assert = require("node:assert/strict");
const daily = require("../utils/dailyEvaluation");
const { portionAyahs, formatPortion } = require("../utils/quran");
const { parsePortion } = require("../utils/education");

const at = (time) => daily.dateAtLocalTime("2026-01-10", time);

test("late only from half an hour after the start time", () => {
  assert.equal(daily.attendanceFor(at("16:29"), "16:00"), "present");
  assert.equal(daily.attendanceFor(at("16:30"), "16:00"), "late");
  assert.equal(daily.attendanceFor(at("15:00"), "16:00"), "present");
  assert.equal(daily.attendanceFor(at("17:00"), null), null);
});

test("far review can run from one surah to another", () => {
  const p = parsePortion({ surah: 78, toSurah: 80, fromAyah: 1, toAyah: 42 }, { span: true });
  assert.equal(p.toSurah, 80);
  assert.equal(portionAyahs(p), 40 + 46 + 42);
  assert.equal(formatPortion(p), "من سورة النبأ إلى سورة عبس");
  assert.equal(parsePortion({ surah: 78, toSurah: 80, fromAyah: 1, toAyah: 40 }).toSurah, undefined);
  assert.throws(() => parsePortion({ surah: 80, toSurah: 78, fromAyah: 1, toAyah: 5 }, { span: true }));
});
