// الماليات: الحسابات بأرقام متوقعة، منع التكرار، الإلغاء والتصحيح بلا حذف، الصلاحيات وخصوصية ولي الأمر — بيانات وهمية فقط
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const Payment = require("../../models/paymentModel");
const HalaqaReport = require("../../models/halaqaReportModel");
const AuditLog = require("../../models/auditLogModel");
const { Charge } = require("../../models/financeModels");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

const ctx = {};
const api = (method, path, token, body, headers) => h.api(method, path, { token, body, headers });
const ok = (res, status = 200) => assert.equal(res.status, status, JSON.stringify(res.json));

before(async () => {
  await h.start();
  const admin = await h.createUser({ name: "مدير المالية", phone: "01000000071", role: "admin" });
  const teacher = await h.createUser({ name: "معلم بدون صلاحية", phone: "01100000071", role: "teacher" });
  const accountant = await h.createUser({ name: "مشرف مالي", phone: "01100000072", role: "supervisor" });
  const p1 = await h.createUser({ name: "ولي أمر أول", phone: "01200000071", role: "parent" });
  const p2 = await h.createUser({ name: "ولي أمر ثان", phone: "01200000072", role: "parent" });
  const hA = await Halaqa.create({ name: "حلقة الماليات", teacher: teacher._id, days: [0, 1, 2, 3, 4, 5, 6] });
  const c1 = await Student.create({ fullName: "أحمد الأول", age: 10, gender: "male", parent: p1._id, halaqa: hA._id });
  const c2 = await Student.create({ fullName: "سارة الأول", age: 8, gender: "female", parent: p1._id, halaqa: hA._id });
  const c3 = await Student.create({ fullName: "خالد الثاني", age: 9, gender: "male", parent: p2._id, halaqa: hA._id });
  Object.assign(ctx, { admin, teacher, accountant, p1, p2, hA, c1, c2, c3 });
  for (const [key, phone] of [["A", "01000000071"], ["T", "01100000071"], ["F", "01100000072"], ["P1", "01200000071"], ["P2", "01200000072"]]) {
    ctx[key] = (await h.login(phone)).token;
  }
});

test("permissions: no finance access without the permission; admin can grant it", async () => {
  ok(await api("GET", "/finance/overview", ctx.T), 403);
  ok(await api("GET", "/finance/overview", ctx.F), 403);
  ok(await api("GET", `/students/${ctx.c1._id}/subscription`, ctx.T), 403);
  ok(await api("PUT", `/students/${ctx.c1._id}/subscription`, ctx.T, { amount: 1 }), 403);
  ok(await api("GET", "/finance/students", ctx.P1), 403);
  ok(await api("PATCH", `/users/${ctx.accountant._id}`, ctx.A, { permissions: ["finance", "bogus"] }), 400);
  const granted = await api("PATCH", `/users/${ctx.accountant._id}`, ctx.A, { permissions: ["finance"] });
  ok(granted);
  assert.deepEqual(granted.json.data.permissions, ["finance"]);
  ok(await api("GET", "/finance/overview", ctx.F));
  assert.ok(await AuditLog.exists({ action: "user.permissions" }));
});

test("subscriptions, sibling discount, exemption and idempotent charge generation", async () => {
  ok(await api("PUT", "/finance/settings", ctx.F, { sibling: { enabled: true, rules: [{ fromChild: 2, percent: 10 }] } }));
  ok(await api("PUT", `/students/${ctx.c1._id}/subscription`, ctx.F, { amount: 300, startDate: "2026-10-01", renewalDate: "2026-10-01" }));
  ok(await api("PUT", `/students/${ctx.c2._id}/subscription`, ctx.F, { amount: "250", discount: { label: "منحة", percent: 20 }, startDate: "2026-10-01", renewalDate: "2026-10-01" }));
  ok(await api("PUT", `/students/${ctx.c3._id}/subscription`, ctx.F, { amount: 200, exemption: { percent: 50 }, startDate: "2026-10-01", renewalDate: "2026-10-01" }), 400);
  ok(await api("PUT", `/students/${ctx.c3._id}/subscription`, ctx.F, { amount: 200, exemption: { percent: 50, reason: "ظروف أسرية" }, startDate: "2026-10-01", renewalDate: "2026-10-01" }));
  ok(await api("PUT", `/students/${ctx.c3._id}/subscription`, ctx.F, { amount: 200.123 }), 400);

  const dry = await api("POST", "/finance/charges/generate", ctx.F, { periodKey: "2026-10", dryRun: true });
  ok(dry);
  assert.equal(dry.json.data.toCreate, 3);
  assert.equal(dry.json.data.totalNet, 575); // 300 + (250 − 50 − 25) + 100
  assert.equal(await Charge.countDocuments(), 0);
  for (const periodKey of ["2026-10", "2026-11", "2026-11"]) ok(await api("POST", "/finance/charges/generate", ctx.F, { periodKey }), 201);
  assert.equal(await Charge.countDocuments({ status: "active" }), 6);
  const c2Charge = await Charge.findOne({ student: ctx.c2._id, periodKey: "2026-10" }).lean();
  assert.deepEqual(c2Charge.discounts.map((d) => [d.kind, d.amountMinor]), [["plan", 5000], ["sibling", 2500]]);
  assert.equal(c2Charge.netMinor, 17500);
  // تعديل الاشتراك لا يغير المستحقات التاريخية
  ok(await api("PUT", `/students/${ctx.c1._id}/subscription`, ctx.F, { amount: 400 }));
  assert.equal((await Charge.findOne({ student: ctx.c1._id, periodKey: "2026-10" })).netMinor, 30000);
});

test("partial payment, idempotency key and duplicate guard", async () => {
  const key = "pay-c1-000000000001";
  const first = await api("POST", "/finance/payments", ctx.F, { student: String(ctx.c1._id), amount: 450, day: "2026-11-05", idempotencyKey: key });
  ok(first, 201);
  assert.ok(first.json.data.payment.receiptNo >= 1);
  assert.equal(first.json.data.ledger.due, 150);
  const again = await api("POST", "/finance/payments", ctx.F, { student: String(ctx.c1._id), amount: 450, day: "2026-11-05", idempotencyKey: key });
  ok(again);
  assert.equal(again.json.duplicate, true);
  assert.equal(again.json.data.ledger.due, 150);
  ok(await api("POST", "/finance/payments", ctx.F, { student: String(ctx.c2._id), amount: 999, idempotencyKey: key }), 409);
  ctx.c1Payment = first.json.data.payment.id;

  ok(await api("POST", "/finance/payments", ctx.F, { student: String(ctx.c3._id), amount: 100, day: "2026-11-06" }), 201);
  const dup = await api("POST", "/finance/payments", ctx.F, { student: String(ctx.c3._id), amount: 100, day: "2026-11-06" });
  ok(dup, 409);
  assert.equal(dup.json.code, "POSSIBLE_DUPLICATE");
  ok(await api("POST", "/finance/payments", ctx.F, { student: String(ctx.c3._id), amount: 50, day: "2099-01-01" }), 400);
  ok(await api("POST", "/finance/payments", ctx.F, { student: String(ctx.c3._id), amount: 50, method: "شيك" }), 400);
});

test("advance payment becomes credit; void and correction keep records", async () => {
  const advance = await api("POST", "/finance/payments", ctx.F, { student: String(ctx.c2._id), amount: 500, day: "2026-11-07" });
  ok(advance, 201);
  assert.equal(advance.json.data.ledger.credit, 150); // 500 − (175 × 2)
  assert.equal(advance.json.data.ledger.due, 0);

  ok(await api("POST", `/finance/payments/${ctx.c1Payment}/void`, ctx.F, {}), 400);
  ok(await api("POST", `/finance/payments/${ctx.c1Payment}/void`, ctx.F, { reason: "سُجلت لطالب خطأ" }));
  ok(await api("POST", `/finance/payments/${ctx.c1Payment}/void`, ctx.F, { reason: "مرة أخرى" }), 404);
  const s1 = await api("GET", `/finance/students/${ctx.c1._id}/statement`, ctx.F);
  ok(s1);
  assert.equal(s1.json.data.due, 600);
  assert.equal(s1.json.data.payments[0].status, "voided");

  const c3Payment = await Payment.findOne({ student: ctx.c3._id, status: "active" }).lean();
  ok(await api("POST", `/finance/payments/${c3Payment._id}/correct`, ctx.F, { reason: "المبلغ الصحيح 120", amount: 120, day: "2026-11-06" }), 201);
  const s3 = await api("GET", `/finance/students/${ctx.c3._id}/statement`, ctx.F);
  assert.equal(s3.json.data.due, 80); // 100 + 100 − 120
  assert.equal(await Payment.countDocuments(), 4); // لا حذف نهائي
  assert.ok(await AuditLog.exists({ action: "finance.payment_void" }));
  assert.ok(await AuditLog.exists({ action: "finance.payment_correct" }));
});

test("legacy subscription endpoints: idempotent payment and soft delete", async () => {
  const before = (await api("GET", `/students/${ctx.c1._id}/subscription`, ctx.F)).json.data;
  const headers = { "Idempotency-Key": "legacy-c1-0000000001" };
  ok(await api("POST", `/students/${ctx.c1._id}/subscription/payments`, ctx.F, { amount: 300, monthsCovered: 1, date: "2026-11-08" }, headers), 201);
  const repeat = await api("POST", `/students/${ctx.c1._id}/subscription/payments`, ctx.F, { amount: 300, monthsCovered: 1, date: "2026-11-08" }, headers);
  ok(repeat);
  const afterPay = repeat.json.data;
  assert.equal(afterPay.dueSource, "ledger");
  assert.equal(afterPay.dueAmount, 300);
  assert.equal(new Date(afterPay.renewalDate).getUTCMonth(), new Date(before.renewalDate).getUTCMonth() + 1); // تمديد مرة واحدة فقط
  const legacyPayment = afterPay.history[0];
  const removed = await api("DELETE", `/students/${ctx.c1._id}/subscription/payments/${legacyPayment.id}`, ctx.F);
  ok(removed);
  assert.equal(removed.json.data.dueAmount, 600);
  assert.equal((await Payment.findById(legacyPayment.id)).status, "voided");
});

test("parent sees only own children, without internal notes", async () => {
  await Payment.updateMany({ student: ctx.c2._id }, { notes: "ملاحظة مالية داخلية" });
  const own = await api("GET", `/finance/students/${ctx.c2._id}/statement`, ctx.P1);
  ok(own);
  assert.equal(own.json.data.credit, 150);
  assert.ok(!JSON.stringify(own.json).includes("ملاحظة مالية داخلية"));
  assert.ok(own.json.data.payments.every((p) => p.notes === undefined && p.recordedBy === undefined));
  ok(await api("GET", `/finance/students/${ctx.c1._id}/statement`, ctx.P2), 404);
  ok(await api("GET", `/finance/students/${ctx.c3._id}/statement`, ctx.T), 403);
  const sub = await api("GET", `/students/${ctx.c2._id}/subscription`, ctx.P1);
  ok(sub);
  assert.ok(!JSON.stringify(sub.json).includes("ملاحظة مالية داخلية"));
  const receipt = own.json.data.payments[0];
  ok(await api("GET", `/finance/payments/${receipt.id}/receipt`, ctx.P1));
  ok(await api("GET", `/finance/payments/${receipt.id}/receipt`, ctx.P2), 404);
});

test("expenses, staff payouts, treasury and reports match expected numbers", async () => {
  ok(await api("POST", "/finance/expenses", ctx.F, { category: "غير موجود", amount: 10 }), 400);
  const exp = await api("POST", "/finance/expenses", ctx.F, { category: "إيجار", amount: "75.50", day: "2026-11-10", idempotencyKey: "expense-0000000001" });
  ok(exp, 201);
  ok(await api("POST", "/finance/expenses", ctx.F, { category: "إيجار", amount: "75.50", day: "2026-11-10", idempotencyKey: "expense-0000000001" }));
  ok(await api("POST", "/finance/treasury/entries", ctx.F, { kind: "opening", amount: 1000, day: "2026-09-30", note: "رصيد افتتاحي" }), 201);

  ok(await api("POST", "/finance/staff/rules", ctx.F, { user: String(ctx.teacher._id), basis: "per_session", rate: 50, effectiveFrom: "2026-11-01" }), 201);
  for (const day of ["2026-11-02", "2026-11-03"]) await HalaqaReport.create({ halaqa: ctx.hA._id, teacher: ctx.teacher._id, date: new Date(`${day}T12:00:00Z`), day, status: "completed" });
  await HalaqaReport.create({ halaqa: ctx.hA._id, teacher: ctx.teacher._id, date: new Date("2026-11-04T12:00:00Z"), day: "2026-11-04", status: "open" });
  ok(await api("POST", "/finance/payouts/compute", ctx.F, { periodKey: "2026-11" }), 201);
  ok(await api("POST", "/finance/payouts/compute", ctx.F, { periodKey: "2026-11" }), 201);
  const payouts = (await api("GET", "/finance/payouts?periodKey=2026-11", ctx.F)).json.data;
  assert.equal(payouts.length, 1);
  assert.equal(payouts[0].base, 100);
  ok(await api("POST", `/finance/payouts/${payouts[0].id}/pay`, ctx.F, {}), 400); // لازم اعتماد أولًا
  ok(await api("PATCH", `/finance/payouts/${payouts[0].id}`, ctx.F, { adjustments: [{ label: "مكافأة", amount: 25 }] }));
  ok(await api("POST", `/finance/payouts/${payouts[0].id}/approve`, ctx.F, {}));
  ok(await api("PATCH", `/finance/payouts/${payouts[0].id}`, ctx.F, { adjustments: [] }), 400);
  const paid = await api("POST", `/finance/payouts/${payouts[0].id}/pay`, ctx.F, { day: "2026-11-28", amount: 50, idempotencyKey: "salary-part-0001" });
  ok(paid, 201);
  assert.equal(paid.json.data.state, "partial");
  assert.equal(paid.json.data.remaining, 75);
  const duplicate = await api("POST", `/finance/payouts/${payouts[0].id}/pay`, ctx.F, { day: "2026-11-28", amount: 50, idempotencyKey: "salary-part-0001" });
  ok(duplicate);
  assert.equal(duplicate.json.duplicate, true);
  const final = await api("POST", `/finance/payouts/${payouts[0].id}/pay`, ctx.F, { day: "2026-11-28", idempotencyKey: "salary-final-0002" });
  ok(final, 201);
  assert.equal(final.json.data.state, "paid");
  const mine = await api("GET", "/finance/payouts/mine", ctx.T);
  ok(mine);
  assert.equal(mine.json.data[0].paid, 125);
  ok(await api("GET", `/finance/payouts/payments/${paid.json.data.paymentId}/receipt`, ctx.T));

  const treasury = (await api("GET", "/finance/treasury?from=2026-11-01&to=2026-11-30", ctx.F)).json.data;
  // دفعات نوفمبر الفعالة: 500 (سارة) + 120 (خالد المصححة) = 620؛ مصروف 75.50؛ مستحق معلم 125
  assert.equal(treasury.opening, 1000);
  assert.equal(treasury.inflow, 620);
  assert.equal(treasury.outflow, 200.5);
  assert.equal(treasury.closing, 1419.5);

  const report = (await api("GET", "/finance/reports?from=2026-10-01&to=2026-11-30", ctx.F)).json.data;
  assert.equal(report.totals.accrued, 1150); // (300 + 175 + 100) × 2
  assert.equal(report.totals.discounts, 350); // (50 + 25 + 100) × 2
  assert.equal(report.totals.collected, 620);
  assert.equal(report.totals.expenses, 75.5);
  assert.equal(report.totals.staff, 125);
  assert.equal(report.totals.outstanding, 680); // أحمد 600 + خالد 80
  assert.equal(report.totals.credit, 150);
  const scoped = (await api("GET", `/finance/reports?from=2026-10-01&to=2026-11-30&student=${ctx.c3._id}`, ctx.F)).json.data;
  assert.equal(scoped.totals.accrued, 200);
  assert.equal(scoped.totals.collected, 120);
  assert.equal(scoped.totals.netCash, null);
});
