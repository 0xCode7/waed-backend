const test = require("node:test");
const assert = require("node:assert/strict");
const { fajrTime } = require("../utils/prayerTimes");
const fajrCall = require("../utils/fajrCall");
const { nextByStudent } = require("../utils/sessionReport");

const cairoClock = (date) => date.toLocaleTimeString("en-GB", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit" });
const minutesApart = (a, b) => Math.abs(Number(a.slice(0, 2)) * 60 + Number(a.slice(3)) - (Number(b.slice(0, 2)) * 60 + Number(b.slice(3))));

test("fajr time for Cairo matches the Egyptian authority within 2 minutes", () => {
  // مواقيت منشورة للقاهرة (الهيئة المصرية العامة للمساحة)
  assert.ok(minutesApart(cairoClock(fajrTime("2026-12-24")), "05:14") <= 2);
  assert.ok(minutesApart(cairoClock(fajrTime("2026-03-20")), "04:31") <= 2);
  // الصيف بالتوقيت الصيفي المصري
  assert.ok(minutesApart(cairoClock(fajrTime("2026-06-21")), "04:08") <= 2);
});

test("fajr time depends on location and rejects bad input", () => {
  const cairo = fajrTime("2026-12-24");
  const alex = fajrTime("2026-12-24", { lat: 31.2001, lng: 29.9187 });
  assert.ok(alex > cairo);
  assert.equal(fajrTime("bad-day"), null);
  assert.equal(fajrTime("2026-12-24", { lat: NaN, lng: 31 }), null);
});

test("call is posted offset minutes after fajr and only within the late window", () => {
  const initiative = { call: { offsetMinutes: 10 }, timezone: "Africa/Cairo" };
  const at = fajrCall.postTimeFor(initiative, "2026-12-24");
  assert.equal(at.getTime() - fajrTime("2026-12-24").getTime(), 10 * 60000);
  assert.equal(fajrCall.isDue(initiative, "2026-12-24", new Date(at.getTime() - 60000)), false);
  assert.equal(fajrCall.isDue(initiative, "2026-12-24", at), true);
  assert.equal(fajrCall.isDue(initiative, "2026-12-24", new Date(at.getTime() + (fajrCall.LATEST_MINUTES + 1) * 60000)), false);
  assert.equal(fajrCall.postTimeFor({ call: {} }, "2026-12-24").getTime() - fajrTime("2026-12-24").getTime(), 10 * 60000);
});

test("call text differs for girls halaqas and keys are per halaqa per day", () => {
  assert.match(fajrCall.callText(true), /نجمات الفجر/);
  assert.match(fajrCall.callText(false), /أبطال الفجر/);
  assert.notEqual(fajrCall.keyFor("i", "h1", "2026-12-24"), fajrCall.keyFor("i", "h2", "2026-12-24"));
  assert.notEqual(fajrCall.keyFor("i", "h1", "2026-12-24"), fajrCall.keyFor("i", "h1", "2026-12-25"));
});

test("next-session homework is grouped per student with the three sheet columns", () => {
  const map = nextByStudent([
    { student: "a", type: "memorization", portion: { surah: 2, fromAyah: 1, toAyah: 5 } },
    { student: "a", type: "review", portion: { surah: 78, fromAyah: 1, toAyah: 40 } },
    { student: "a", type: "far_review", portion: { surah: 67, fromAyah: 1, toAyah: 30 }, description: "مع التجويد" },
    { student: "b", type: "other", description: "تلاوة" },
    { student: "b", type: "unknown", description: "x" },
  ]);
  assert.deepEqual(map.get("a").memorization.portion, { surah: 2, fromAyah: 1, toAyah: 5 });
  assert.equal(map.get("a").review.portion.surah, 78);
  assert.equal(map.get("a").farReview.description, "مع التجويد");
  assert.deepEqual(map.get("b"), { other: { portion: null, description: "تلاوة" } });
});
