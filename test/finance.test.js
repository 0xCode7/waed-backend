// الحسابات المالية بأرقام متوقعة مسبقًا (دوال نقية)
const test = require("node:test");
const assert = require("node:assert/strict");
const { toMinor, toPounds, percentToBp, applyBp } = require("../utils/money");
const { computeDiscounts, allocate, siblingBpFor, rankSiblings, isBillingMonth, dueDayIn } = require("../utils/ledger");

test("toMinor parses money without floating point errors", () => {
  assert.equal(toMinor("150"), 15000);
  assert.equal(toMinor("150.5"), 15050);
  assert.equal(toMinor(0.1 + 0.2 === 0.3 ? 0.3 : "0.30"), 30);
  assert.equal(toMinor(19.99), 1999);
  assert.equal(toMinor("١٢٥٫٧٥"), 12575);
  assert.throws(() => toMinor(0.1 + 0.2), /غير صحيح/);
  assert.throws(() => toMinor("-5"), /غير صحيح/);
  assert.throws(() => toMinor("1.234"), /غير صحيح/);
  assert.throws(() => toMinor(0), /أكبر من صفر/);
  assert.equal(toMinor(0, { allowZero: true }), 0);
  assert.equal(toPounds(1999), 19.99);
});

test("percent and rounding use integer math (half up to the piaster)", () => {
  assert.equal(percentToBp(12.5), 1250);
  assert.throws(() => percentToBp(101));
  assert.throws(() => percentToBp(10.555));
  assert.equal(applyBp(15500, 1500), 2325); // 15% من 155 = 23.25
  assert.equal(applyBp(333, 5000), 167); // 1.665 → 1.67
});

test("discounts are computed on the gross once and never exceed it", () => {
  const r = computeDiscounts({ grossMinor: 30000, planBp: 1000, siblingBp: 1500, fixedMinor: 1000 });
  // 300: خطة 10% = 30، إخوة 15% = 45، ثابت 10 → صافي 215
  assert.deepEqual(r.discounts.map((d) => d.amountMinor), [3000, 4500, 1000]);
  assert.equal(r.netMinor, 21500);
  const full = computeDiscounts({ grossMinor: 30000, planBp: 1000, exemptionBp: 10000 });
  assert.equal(full.netMinor, 0);
  assert.equal(full.discountMinor, 30000);
  const capped = computeDiscounts({ grossMinor: 5000, fixedMinor: 9000 });
  assert.equal(capped.netMinor, 0);
});

test("FIFO allocation: partial, advance and voided records", () => {
  const charges = [
    { _id: "c2", dueDay: "2026-11-01", netMinor: 30000, createdAt: 2 },
    { _id: "c1", dueDay: "2026-10-01", netMinor: 30000, createdAt: 1 },
    { _id: "cv", dueDay: "2026-09-01", netMinor: 99900, status: "voided" },
  ];
  const partial = allocate(charges, [{ amountMinor: 45000 }, { amountMinor: 99999, status: "voided" }], { today: "2026-11-20", graceDays: 7 });
  assert.equal(partial.totalChargedMinor, 60000);
  assert.equal(partial.totalPaidMinor, 45000);
  assert.equal(partial.dueMinor, 15000);
  assert.deepEqual(partial.rows.map((r) => [r.charge._id, r.paidMinor, r.status]), [["c1", 30000, "paid"], ["c2", 15000, "partial_overdue"]]);
  assert.equal(partial.overdueMinor, 15000);
  const advance = allocate(charges, [{ amountMinor: 70000 }, { amount: 50 }], { today: "2026-11-02", graceDays: 7 });
  assert.equal(advance.creditMinor, 15000); // 700 + 50 (دفعة قديمة بالجنيه) − 600
  assert.equal(advance.dueMinor, 0);
  assert.equal(advance.overdueMinor, 0);
});

test("sibling rules and ranking", () => {
  const sibling = { enabled: true, rules: [{ fromChild: 2, bp: 1000 }, { fromChild: 3, bp: 2000 }] };
  assert.equal(siblingBpFor(1, sibling), 0);
  assert.equal(siblingBpFor(2, sibling), 1000);
  assert.equal(siblingBpFor(4, sibling), 2000);
  assert.equal(siblingBpFor(3, { enabled: false, rules: sibling.rules }), 0);
  const ranks = rankSiblings([{ id: "a", grossMinor: 20000, createdAt: 1 }, { id: "b", grossMinor: 30000, createdAt: 2 }, { id: "c", grossMinor: 20000, createdAt: 0 }]);
  assert.deepEqual([ranks.get("b"), ranks.get("c"), ranks.get("a")], [1, 2, 3]);
});

test("billing cycles and due days", () => {
  assert.equal(isBillingMonth("monthly", "2026-01-15", "2026-03"), true);
  assert.equal(isBillingMonth("monthly", "2026-04-15", "2026-03"), false);
  assert.equal(isBillingMonth("quarterly", "2026-01-15", "2026-04"), true);
  assert.equal(isBillingMonth("quarterly", "2026-01-15", "2026-03"), false);
  assert.equal(isBillingMonth("yearly", "2025-09-01", "2026-09"), true);
  assert.equal(isBillingMonth("once", "2026-01-01", "2026-01"), false);
  assert.equal(dueDayIn("2026-02", 31), "2026-02-28");
  assert.equal(dueDayIn("2026-12", 5), "2026-12-05");
});
