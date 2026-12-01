const test = require("node:test");
const assert = require("node:assert/strict");
const {
  addMonths,
  netAmount,
  unpaidPeriods,
  computeStatus,
  computeDueAmount,
  summarizeSubscription,
} = require("../utils/subscriptionStatus");
const { summarizeAttendance, summarizeProgress } = require("../utils/progress");

const now = new Date(2026, 11, 1, 10); // 1 ديسمبر 2026
const day = (offset) => new Date(2026, 11, 1 + offset, 12);
const sub = (renewalDate, extra = {}) => ({ amount: 350, renewalDate, state: "active", ...extra });

test("addMonths keeps the day and clamps to month end", () => {
  assert.equal(addMonths(new Date(2026, 0, 31), 1).getDate(), 28);
  assert.equal(addMonths(new Date(2026, 0, 15), 1).getMonth(), 1);
  assert.equal(addMonths(new Date(2026, 2, 15), -1).getMonth(), 1);
});

test("netAmount applies the discount percent", () => {
  assert.equal(netAmount({ amount: 350 }), 350);
  assert.equal(netAmount({ amount: 350, discount: { percent: 10 } }), 315);
});

test("computeStatus follows the renewal date", () => {
  assert.equal(computeStatus(sub(day(10)), now), "active");
  assert.equal(computeStatus(sub(day(3)), now), "due");
  assert.equal(computeStatus(sub(day(0)), now), "due");
  assert.equal(computeStatus(sub(day(-7)), now), "due");
  assert.equal(computeStatus(sub(day(-8)), now), "overdue");
  assert.equal(computeStatus(sub(day(-30), { state: "suspended" }), now), "suspended");
  assert.equal(computeStatus(sub(day(10), { state: "expired" }), now), "expired");
});

test("dueAmount counts every unpaid month", () => {
  assert.equal(computeDueAmount(sub(day(10)), now), 0);
  assert.equal(computeDueAmount(sub(day(2)), now), 350);
  assert.equal(unpaidPeriods(day(-40), now), 2);
  assert.equal(computeDueAmount(sub(day(-40)), now), 700);
  assert.equal(computeDueAmount(sub(day(-40), { state: "suspended" }), now), 0);
});

test("summarizeSubscription matches the frontend payment card shape", () => {
  const summary = summarizeSubscription(
    { _id: "s1", plan: "اشتراك شهري", amount: 350, discount: { label: "خصم الأخوة", percent: 10 }, startDate: day(-60), renewalDate: day(14), state: "active" },
    [
      { _id: "p1", amount: 315, date: day(-46), method: "نقدًا" },
      { _id: "p2", amount: 315, date: day(-16), method: "تحويل بنكي" },
    ],
    now,
  );
  assert.equal(summary.status, "active");
  assert.equal(summary.amount, 315);
  assert.equal(summary.baseAmount, 350);
  assert.equal(summary.dueAmount, 0);
  assert.deepEqual(summary.discount, { label: "خصم الأخوة", percent: 10 });
  assert.equal(summary.lastPayment.id, "p2");
  assert.equal(summary.history.length, 2);
  assert.equal(summarizeSubscription(null), null);
  assert.equal(summarizeSubscription({ amount: 100, renewalDate: day(30), discount: { percent: 0 } }, [], now).discount, null);
});

test("summarizeAttendance counts late as attended", () => {
  const result = summarizeAttendance([
    { attendance: "present" }, { attendance: "late" }, { attendance: "absent" }, { attendance: "excused" },
  ]);
  assert.equal(result.percent, 50);
  assert.equal(summarizeAttendance([]).percent, null);
});

test("summarizeProgress builds memorization summary from follow-ups", () => {
  const records = [
    { report: { date: day(13) }, revision: "البقرة 1-20", revisionJuz: 0.5, recitationRating: "ممتاز" },
    { report: { date: day(11) }, newMemorization: "سورة النساء", revisionJuz: 1, recitationRating: "جيد" },
    { report: { date: day(-26) }, newMemorization: "آل عمران", revisionJuz: 2 },
  ];
  const midMonth = day(14);
  const progress = summarizeProgress({ memorizedJuz: 8, level: "متوسط" }, records, midMonth);
  assert.equal(progress.memorizedJuz, 8);
  assert.equal(progress.level, "متوسط");
  assert.equal(progress.reviewJuz, 1.5); // المراجعة في ديسمبر بس
  assert.equal(progress.recitationsThisMonth, 2);
  assert.equal(progress.lastRating, "ممتاز");
  assert.deepEqual(progress.lastRecitation, { date: day(11), surah: "سورة النساء" });
  assert.equal(progress.currentMemorization, null);
  assert.equal(progress.revision, "البقرة 1-20");

  const empty = summarizeProgress({ memorizedJuz: 0 }, [], now);
  assert.equal(empty.reviewJuz, null);
  assert.equal(empty.recitationsThisMonth, 0);
  assert.equal(empty.lastRecitation, null);
});
