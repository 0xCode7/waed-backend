const test = require("node:test");
const assert = require("node:assert/strict");
const { parseSettings, dueHalaqas, centerClock, periodIndex } = require("../utils/autoReminders");

test("dueHalaqas: only the halaqa's day, after its time plus the delay", () => {
  const list = [
    { _id: "a", days: [6], startTime: "16:00" },
    { _id: "b", days: [0], startTime: "16:00" },
    { _id: "c", days: [6], startTime: "18:00" },
    { _id: "d", days: [6] },
  ];
  assert.deepEqual(dueHalaqas(list, 6, 17 * 60 + 30, 90).map((h) => h._id), ["a"]);
  assert.deepEqual(dueHalaqas(list, 6, 17 * 60 + 29, 90).map((h) => h._id), []);
  // amsbare7 (minutesNow = null): every halaqa of that day, even without a time
  assert.deepEqual(dueHalaqas(list, 6, null, 0).map((h) => h._id), ["a", "c", "d"]);
});

test("dueHalaqas reads the days from the old schedule text", () => {
  assert.equal(dueHalaqas([{ _id: "x", schedule: "السبت والثلاثاء 4 م", startTime: "16:00" }], 2, 20 * 60, 90).length, 1);
});

test("parseSettings validates ranges", () => {
  assert.deepEqual(parseSettings("session", { enabled: false, afterMinutes: 60 }), { enabled: false, afterMinutes: 60 });
  assert.throws(() => parseSettings("session", { afterMinutes: 5 }));
  assert.throws(() => parseSettings("fees", { repeatDays: 1 }));
  assert.deepEqual(parseSettings("fees", { enabled: true, hour: 12 }), { enabled: true, hour: 12 });
});

test("centerClock uses Cairo time", () => {
  const c = centerClock(new Date("2026-12-26T14:30:00Z")); // Saturday 16:30 in Cairo (UTC+2)
  assert.equal(c.weekday, 6);
  assert.equal(c.minutes, 16 * 60 + 30);
});

test("periodIndex changes every repeatDays days", () => {
  assert.equal(periodIndex("2026-12-02", 7), periodIndex("2026-12-02", 7));
  assert.notEqual(periodIndex("2026-12-01", 7), periodIndex("2026-12-15", 7));
});
