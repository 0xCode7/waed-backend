// الإدارة المالية: مستحقات، دفعات وإيصالات، مصروفات، مستحقات المعلمين، الخزينة، والتقارير.
// قواعد: المبالغ بالقروش (utils/money)، لا حذف نهائي (إلغاء بسبب + سجل تدقيق)، منع تكرار الدفع (idempotencyKey)،
// المستحقات لقطة ثابتة لا تتغير بتعديل الاشتراك، والأرصدة تُحسب من الدفتر دائمًا (utils/ledger).
const crypto = require("crypto");
const Student = require("../models/studentModel");
const User = require("../models/userModel");
const Halaqa = require("../models/halaqaModel");
const HalaqaReport = require("../models/halaqaReportModel");
const Enrollment = require("../models/enrollmentModel");
const Subscription = require("../models/subscriptionModel");
const Payment = require("../models/paymentModel");
const Setting = require("../models/settingModel");
const { nextSequence } = require("../models/counterModel");
const { FeePlan, Charge, Expense, StaffRule, StaffPayout, StaffPayoutPayment, TreasuryEntry } = require("../models/financeModels");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const audit = require("../utils/audit");
const { notify } = require("../utils/notify");
const { assertObjectId } = require("../utils/validation");
const { today, assertDay, addDays, dayOf, parsePeriod } = require("../utils/dates");
const { toMinor, toPounds, percentToBp } = require("../utils/money");
const {
  computeDiscounts, siblingBpFor, rankSiblings, isBillingMonth, dueDayIn, lastDayOf, paymentMinor,
} = require("../utils/ledger");
const { grossMinorOf, addMonths } = require("../utils/subscriptionStatus");
const { SETTINGS_KEY, loadSettings, ledgersFor, ledgerFor, paymentDay } = require("../utils/financeLedger");
const { hasPermission } = require("./authController");

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const KEY_RE = /^[A-Za-z0-9_-]{8,80}$/;
const CYCLES = ["monthly", "quarterly", "yearly", "once"];
const CYCLE_LABELS = { monthly: "شهري", quarterly: "ربع سنوي", yearly: "سنوي", once: "مرة واحدة" };
const MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const monthLabel = (key) => `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;

const text = (value, max, label, { required = false } = {}) => {
  if (value === undefined || value === null || value === "") {
    if (required) throw new AppError(`${label} مطلوب`, 400);
    return undefined;
  }
  if (typeof value !== "string") throw new AppError(`${label} غير صحيح`, 400);
  const trimmed = value.trim();
  if (required && !trimmed) throw new AppError(`${label} مطلوب`, 400);
  if (trimmed.length > max) throw new AppError(`${label} أطول من المسموح (${max} حرفًا)`, 400);
  return trimmed || undefined;
};
const reasonOf = (body) => text(body?.reason, 300, "سبب الإلغاء", { required: true });
const dayOrToday = (value, label = "التاريخ") => (value ? assertDay(value, `${label} غير صحيح`) : today());

function idempotencyKey(req) {
  const key = req.get("Idempotency-Key") || req.body?.idempotencyKey;
  if (key === undefined || key === null || key === "") return undefined;
  if (typeof key !== "string" || !KEY_RE.test(key)) throw new AppError("مفتاح منع التكرار غير صحيح", 400);
  return key;
}

const money = (minor) => toPounds(minor);
const isDuplicateKey = (error) => error?.code === 11000;

// ===== العرض =====
const viewCharge = (row) => ({
  id: row.charge._id,
  description: row.charge.description,
  periodKey: row.charge.periodKey,
  dueDay: row.charge.dueDay,
  gross: money(row.charge.grossMinor),
  discounts: (row.charge.discounts || []).map((d) => ({ kind: d.kind, label: d.label, amount: money(d.amountMinor) })),
  net: money(row.charge.netMinor),
  paid: money(row.paidMinor),
  remaining: money(row.remainingMinor),
  status: row.status,
});
const viewPayment = (payment, { staff = true } = {}) => ({
  id: payment._id,
  day: paymentDay(payment),
  amount: money(paymentMinor(payment)),
  method: payment.method,
  receiptNo: payment.receiptNo ?? null,
  status: payment.status || "active",
  ...(staff ? {
    notes: payment.notes || null,
    monthsCovered: payment.monthsCovered,
    recordedBy: payment.recordedBy?.name || null,
    voidReason: payment.voidReason || null,
    voidedAt: payment.voidedAt || null,
    replaces: payment.replaces || null,
    student: payment.student?.fullName ? { id: payment.student._id, name: payment.student.fullName } : undefined,
  } : {}),
});
const viewLedger = (ledger) => ({
  totalCharged: money(ledger.totalChargedMinor),
  totalPaid: money(ledger.totalPaidMinor),
  balance: money(ledger.balanceMinor),
  due: money(ledger.dueMinor),
  credit: money(ledger.creditMinor),
  overdue: money(ledger.overdueMinor),
});

// ===== الإعدادات =====
exports.getSettings = catchAsync(async (req, res) => {
  const settings = await loadSettings();
  res.json({ success: true, data: { ...settings, sibling: { ...settings.sibling, rules: settings.sibling.rules.map((r) => ({ fromChild: r.fromChild, percent: r.bp / 100 })) } } });
});

exports.updateSettings = catchAsync(async (req, res) => {
  const body = req.body || {};
  const before = await loadSettings();
  const next = { ...before };
  if (body.dueDayOfMonth !== undefined) {
    if (!Number.isInteger(body.dueDayOfMonth) || body.dueDayOfMonth < 1 || body.dueDayOfMonth > 28) throw new AppError("يوم الاستحقاق من 1 إلى 28", 400);
    next.dueDayOfMonth = body.dueDayOfMonth;
  }
  if (body.graceDays !== undefined) {
    if (!Number.isInteger(body.graceDays) || body.graceDays < 0 || body.graceDays > 60) throw new AppError("مهلة السماح من 0 إلى 60 يومًا", 400);
    next.graceDays = body.graceDays;
  }
  const list = (value, label) => {
    if (!Array.isArray(value) || value.length > 30) throw new AppError(`${label} غير صحيحة`, 400);
    const items = [...new Set(value.map((item) => text(item, 60, label, { required: true })))];
    if (!items.length) throw new AppError(`أضف عنصرًا واحدًا على الأقل في ${label}`, 400);
    return items;
  };
  if (body.paymentMethods !== undefined) next.paymentMethods = list(body.paymentMethods, "طرق الدفع");
  if (body.expenseCategories !== undefined) next.expenseCategories = list(body.expenseCategories, "تصنيفات المصروفات");
  if (body.sibling !== undefined) {
    const { enabled, rules = [] } = body.sibling || {};
    if (typeof enabled !== "boolean" || !Array.isArray(rules) || rules.length > 5) throw new AppError("إعدادات خصم الإخوة غير صحيحة", 400);
    const parsed = rules.map((rule) => {
      if (!Number.isInteger(rule?.fromChild) || rule.fromChild < 2 || rule.fromChild > 10) throw new AppError("ترتيب الابن في خصم الإخوة من 2 إلى 10", 400);
      return { fromChild: rule.fromChild, bp: percentToBp(rule.percent, "نسبة خصم الإخوة") };
    });
    if (new Set(parsed.map((r) => r.fromChild)).size !== parsed.length) throw new AppError("ترتيب الابن مكرر في قواعد خصم الإخوة", 400);
    if (enabled && !parsed.length) throw new AppError("أضف قاعدة واحدة على الأقل لتفعيل خصم الإخوة", 400);
    next.sibling = { enabled, rules: parsed.sort((a, b) => a.fromChild - b.fromChild) };
  }
  await Setting.findOneAndUpdate({ key: SETTINGS_KEY }, { value: next, updatedBy: req.user._id }, { upsert: true });
  await audit.record(req.user, {
    action: "finance.settings", entity: { type: "finance", label: "الإعدادات المالية" }, summary: "تعديل الإعدادات المالية",
    changes: audit.diff(before, next, ["dueDayOfMonth", "graceDays", "paymentMethods", "expenseCategories", "sibling"]),
  });
  req.body = {};
  return exports.getSettings(req, res);
});

// ===== خطط الرسوم =====
exports.listFeePlans = catchAsync(async (req, res) => {
  const plans = await FeePlan.find().populate("program", "name").sort({ active: -1, name: 1 }).lean();
  res.json({ success: true, data: plans.map((p) => ({ id: p._id, name: p.name, amount: money(p.amountMinor), cycle: p.cycle, program: p.program ? { id: p.program._id, name: p.program.name } : null, active: p.active, notes: p.notes || null })) });
});

function parseFeePlan(body, partial = false) {
  const out = {};
  if (!partial || body.name !== undefined) out.name = text(body.name, 120, "اسم الخطة", { required: true });
  if (!partial || body.amount !== undefined) out.amountMinor = toMinor(body.amount, { label: "قيمة الرسوم", allowZero: true });
  if (body.cycle !== undefined) {
    if (!CYCLES.includes(body.cycle)) throw new AppError("دورية الرسوم غير صحيحة", 400);
    out.cycle = body.cycle;
  }
  if (body.program !== undefined) out.program = body.program ? assertObjectId(body.program, "البرنامج غير صحيح") : null;
  if (body.active !== undefined) {
    if (typeof body.active !== "boolean") throw new AppError("الحالة غير صحيحة", 400);
    out.active = body.active;
  }
  if (body.notes !== undefined) out.notes = text(body.notes, 300, "الملاحظات") ?? "";
  return out;
}

exports.createFeePlan = catchAsync(async (req, res) => {
  const plan = await FeePlan.create(parseFeePlan(req.body || {}));
  await audit.record(req.user, { action: "finance.fee_plan_create", entity: { type: "fee_plan", id: plan._id, label: plan.name }, summary: `إضافة خطة رسوم ${plan.name} (${money(plan.amountMinor)} ج.م)` });
  res.status(201).json({ success: true, data: { id: plan._id } });
});

exports.updateFeePlan = catchAsync(async (req, res) => {
  const plan = await FeePlan.findById(assertObjectId(req.params.id));
  if (!plan) throw new AppError("خطة الرسوم غير موجودة", 404);
  const before = plan.toObject();
  plan.set(parseFeePlan(req.body || {}, true));
  await plan.save();
  // تعديل الخطة لا يغير المستحقات المولدة سابقًا (لقطة)، فقط الاستحقاقات القادمة للاشتراكات المرتبطة
  await audit.record(req.user, { action: "finance.fee_plan_update", entity: { type: "fee_plan", id: plan._id, label: plan.name }, summary: `تعديل خطة رسوم ${plan.name}`, changes: audit.diff(before, plan.toObject(), ["name", "amountMinor", "cycle", "program", "active"]) });
  res.json({ success: true, data: { id: plan._id } });
});

// ===== نطاق الطلاب للفلاتر =====
async function studentFilterIds(query) {
  const filter = {};
  if (query.student) filter._id = assertObjectId(query.student, "الطالب غير صحيح");
  if (query.halaqa) filter.halaqa = assertObjectId(query.halaqa, "الحلقة غير صحيحة");
  if (query.program) {
    const program = assertObjectId(query.program, "البرنامج غير صحيح");
    const [groups, enrolled] = await Promise.all([
      Halaqa.find({ program }).select("_id").lean(),
      Enrollment.find({ program, open: true }).select("student").lean(),
    ]);
    filter.$or = [{ halaqa: { $in: groups.map((g) => g._id) } }, { _id: { $in: enrolled.map((e) => e.student) } }];
  }
  if (!Object.keys(filter).length) return null;
  return (await Student.find(filter).select("_id").lean()).map((s) => s._id);
}

// ===== أرصدة الطلاب =====
// GET /api/finance/students?q=&halaqa=&program=&status=due|overdue|credit|clear
exports.listBalances = catchAsync(async (req, res) => {
  const filter = { active: true };
  const scoped = await studentFilterIds(req.query);
  if (scoped) filter._id = { $in: scoped };
  if (typeof req.query.q === "string" && req.query.q.trim()) {
    filter.fullName = { $regex: req.query.q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").slice(0, 60), $options: "i" };
  }
  const students = await Student.find(filter).select("fullName halaqa parent").populate("halaqa", "name").sort("fullName").limit(2000).lean();
  const ids = students.map((s) => s._id);
  const [ledgers, subscriptions] = await Promise.all([
    ledgersFor(ids),
    Subscription.find({ student: { $in: ids } }).select("student amount amountMinor discount state cycle").lean(),
  ]);
  const subBy = new Map(subscriptions.map((s) => [String(s.student), s]));
  let rows = students.map((student) => {
    const ledger = ledgers.get(String(student._id));
    const sub = subBy.get(String(student._id));
    const status = ledger.overdueMinor > 0 ? "overdue" : ledger.dueMinor > 0 ? "due" : ledger.creditMinor > 0 ? "credit" : "clear";
    return {
      student: { id: student._id, name: student.fullName, halaqa: student.halaqa?.name || null },
      subscription: sub ? { amount: money(grossMinorOf(sub)), cycle: sub.cycle || "monthly", state: sub.state || "active" } : null,
      ...viewLedger(ledger),
      status,
    };
  });
  const totals = rows.reduce((sum, r) => ({ due: sum.due + Math.round(r.due * 100), overdue: sum.overdue + Math.round(r.overdue * 100), credit: sum.credit + Math.round(r.credit * 100) }), { due: 0, overdue: 0, credit: 0 });
  if (["due", "overdue", "credit", "clear"].includes(req.query.status)) {
    rows = rows.filter((r) => (req.query.status === "due" ? r.due > 0 : r.status === req.query.status));
  }
  res.json({ success: true, results: rows.length, totals: { due: money(totals.due), overdue: money(totals.overdue), credit: money(totals.credit), withoutSubscription: students.length - subscriptions.length }, data: rows });
});

// كشف حساب طالب — الإدارة/المالية، أو ولي الأمر لابنه (بدون ملاحظات أو بيانات داخلية)
exports.getStatement = catchAsync(async (req, res) => {
  const user = req.user;
  const filter = { _id: assertObjectId(req.params.id, "الطالب غير موجود") };
  const isParent = user.role === "parent";
  if (isParent) Object.assign(filter, { parent: user._id, active: true });
  else if (!hasPermission(user, "finance")) throw new AppError("ليس لديك صلاحية", 403);
  const student = await Student.findOne(filter).populate("halaqa", "name").lean();
  if (!student) throw new AppError("الطالب غير موجود أو ليس لديك صلاحية", 404);
  const [ledger, payments, subscription] = await Promise.all([
    ledgerFor(student._id),
    Payment.find({ student: student._id, ...(isParent ? { status: { $ne: "voided" } } : {}) }).populate("recordedBy", "name").sort({ date: -1, createdAt: -1 }).lean(),
    Subscription.findOne({ student: student._id }).lean(),
  ]);
  res.json({
    success: true,
    data: {
      student: { id: student._id, name: student.fullName, halaqa: student.halaqa?.name || null },
      subscription: subscription ? {
        amount: money(grossMinorOf(subscription)), cycle: subscription.cycle || "monthly", cycleLabel: CYCLE_LABELS[subscription.cycle || "monthly"],
        state: subscription.state || "active",
        discount: subscription.discount?.percent ? { label: subscription.discount.label || "خصم", percent: subscription.discount.percent } : null,
        exemption: subscription.exemption?.percent ? { percent: subscription.exemption.percent, ...(isParent ? {} : { reason: subscription.exemption.reason || null }) } : null,
      } : null,
      ...viewLedger(ledger),
      charges: ledger.rows.map(viewCharge).reverse(),
      payments: payments.map((p) => viewPayment(p, { staff: !isParent })),
    },
  });
});

// ===== المستحقات =====
async function studentWithScope(studentId) {
  const student = await Student.findById(assertObjectId(studentId, "الطالب غير صحيح")).populate("halaqa", "name program").lean();
  if (!student) throw new AppError("الطالب غير موجود", 404);
  return student;
}

// توليد مستحقات شهر لكل الاشتراكات الفعالة (آمن عند التكرار: لا يُنشئ مستحقًا موجودًا)
// POST /api/finance/charges/generate { periodKey: "2026-12", dryRun }
exports.generateCharges = catchAsync(async (req, res) => {
  const periodKey = req.body?.periodKey;
  if (typeof periodKey !== "string" || !PERIOD_RE.test(periodKey)) throw new AppError("اختر الشهر (YYYY-MM)", 400);
  const dryRun = req.body?.dryRun === true;
  const settings = await loadSettings();
  const periodEnd = lastDayOf(periodKey);
  const subscriptions = await Subscription.find({ state: "active" }).populate({ path: "student", select: "fullName parent active halaqa createdAt", populate: { path: "halaqa", select: "program" } }).populate("feePlan", "name program").lean();
  const eligible = subscriptions.filter((sub) => sub.student?.active
    && dayOf(sub.startDate) <= periodEnd
    && isBillingMonth(sub.cycle || "monthly", dayOf(sub.startDate), periodKey));

  // خصم الإخوة: ترتيب أبناء نفس ولي الأمر المستحق عليهم في نفس الشهر
  const byParent = new Map();
  eligible.forEach((sub) => {
    const key = String(sub.student.parent);
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push({ id: sub._id, grossMinor: grossMinorOf(sub), createdAt: sub.student.createdAt });
  });
  const ranks = new Map();
  byParent.forEach((list) => rankSiblings(list).forEach((rank, id) => ranks.set(id, rank)));

  const existing = new Set((await Charge.find({ periodKey, status: "active", subscription: { $in: eligible.map((s) => s._id) } }).select("subscription").lean()).map((c) => String(c.subscription)));
  const planned = eligible.filter((sub) => !existing.has(String(sub._id))).map((sub) => {
    const calc = computeDiscounts({
      grossMinor: grossMinorOf(sub),
      planBp: percentToBp(sub.discount?.percent || 0),
      planLabel: sub.discount?.label || "خصم",
      siblingBp: siblingBpFor(ranks.get(String(sub._id)), settings.sibling),
      exemptionBp: percentToBp(sub.exemption?.percent || 0),
      exemptionLabel: sub.exemption?.reason ? `إعفاء: ${sub.exemption.reason}` : "إعفاء",
      fixedMinor: sub.fixedDiscountMinor || 0,
    });
    return {
      student: sub.student._id, subscription: sub._id, feePlan: sub.feePlan?._id || null, periodKey,
      description: `${sub.plan || "اشتراك"} — ${monthLabel(periodKey)}`,
      dueDay: dueDayIn(periodKey, settings.dueDayOfMonth),
      grossMinor: calc.grossMinor, discounts: calc.discounts, netMinor: calc.netMinor,
      halaqa: sub.student.halaqa?._id || null, program: sub.feePlan?.program || sub.student.halaqa?.program || null,
      createdBy: req.user._id, _name: sub.student.fullName,
    };
  });
  const summary = {
    periodKey, eligible: eligible.length, alreadyGenerated: existing.size, toCreate: planned.length,
    totalNet: money(planned.reduce((sum, c) => sum + c.netMinor, 0)),
    preview: planned.slice(0, 50).map((c) => ({ student: c._name, gross: money(c.grossMinor), discounts: c.discounts.map((d) => ({ label: d.label, amount: money(d.amountMinor) })), net: money(c.netMinor) })),
  };
  if (dryRun) return res.json({ success: true, data: { ...summary, dryRun: true } });
  let created = 0;
  for (const item of planned) {
    const { _name, ...doc } = item;
    try {
      await Charge.create(doc);
      created += 1;
    } catch (error) {
      if (!isDuplicateKey(error)) throw error; // طلب متزامن أنشأه بالفعل
    }
  }
  await audit.record(req.user, { action: "finance.charges_generate", entity: { type: "finance", label: monthLabel(periodKey) }, summary: `توليد مستحقات ${monthLabel(periodKey)}: ${created} مستحق`, meta: { periodKey, created, totalNet: summary.totalNet } });
  res.status(201).json({ success: true, data: { ...summary, created } });
});

// رسوم يدوية (رسوم برنامج، كتاب، ...) — POST /api/finance/charges
exports.createCharge = catchAsync(async (req, res) => {
  const body = req.body || {};
  const student = await studentWithScope(body.student);
  const grossMinor = toMinor(body.amount, { label: "قيمة الرسوم" });
  let feePlan = null;
  if (body.feePlan) {
    feePlan = await FeePlan.findById(assertObjectId(body.feePlan, "خطة الرسوم غير صحيحة")).lean();
    if (!feePlan) throw new AppError("خطة الرسوم غير موجودة", 404);
  }
  const calc = computeDiscounts({ grossMinor, planBp: percentToBp(body.discountPercent || 0, "نسبة الخصم"), planLabel: text(body.discountLabel, 80, "سبب الخصم") || "خصم" });
  const charge = await Charge.create({
    student: student._id, feePlan: feePlan?._id || null, periodKey: `manual:${crypto.randomBytes(6).toString("hex")}`,
    description: text(body.description, 200, "وصف الرسوم", { required: true }),
    dueDay: dayOrToday(body.dueDay, "تاريخ الاستحقاق"),
    grossMinor, discounts: calc.discounts, netMinor: calc.netMinor,
    halaqa: student.halaqa?._id || null, program: feePlan?.program || student.halaqa?.program || null, createdBy: req.user._id,
  });
  await audit.record(req.user, { action: "finance.charge_create", entity: { type: "student", id: student._id, label: student.fullName }, summary: `إضافة رسوم «${charge.description}» ${money(charge.netMinor)} ج.م`, meta: { chargeId: charge._id } });
  res.status(201).json({ success: true, data: { id: charge._id } });
});

exports.voidCharge = catchAsync(async (req, res) => {
  const reason = reasonOf(req.body);
  const charge = await Charge.findOneAndUpdate(
    { _id: assertObjectId(req.params.id), status: "active" },
    { status: "voided", voidedAt: new Date(), voidedBy: req.user._id, voidReason: reason },
    { returnDocument: "after" },
  );
  if (!charge) throw new AppError("المستحق غير موجود أو ملغى بالفعل", 404);
  const student = await Student.findById(charge.student).select("fullName").lean();
  await audit.record(req.user, { action: "finance.charge_void", entity: { type: "student", id: charge.student, label: student?.fullName }, summary: `إلغاء مستحق «${charge.description}» (${money(charge.netMinor)} ج.م): ${reason}`, meta: { chargeId: charge._id } });
  res.json({ success: true, message: "تم إلغاء المستحق" });
});

// ===== الدفعات =====
// تسجيل دفعة واحدة بأمان (يُستخدم من المسار الجديد ومن مسار الاشتراك القديم)
async function recordPaymentFor({ req, student, subscription, amountMinor, day, method, notes, monthsCovered = 0, replaces = null }) {
  const key = idempotencyKey(req);
  if (key) {
    const prior = await Payment.findOne({ idempotencyKey: key }).lean();
    if (prior) {
      if (String(prior.student) !== String(student._id) || paymentMinor(prior) !== amountMinor) throw new AppError("مفتاح منع التكرار مستخدم لعملية مختلفة", 409);
      return { payment: prior, duplicate: true };
    }
  } else if (req.body?.confirmDuplicate !== true) {
    // بدون مفتاح (واجهة قديمة): نفس الدفعة من نفس المستخدم خلال دقيقتين غالبًا إعادة إرسال
    const recent = await Payment.exists({
      student: student._id, amountMinor, recordedBy: req.user._id, status: { $ne: "voided" },
      createdAt: { $gte: new Date(Date.now() - 2 * 60 * 1000) },
    });
    if (recent) throw new AppError("تم تسجيل دفعة بنفس المبلغ لهذا الطالب منذ لحظات. إن كانت دفعة جديدة فعلًا أكّد التسجيل.", 409, "POSSIBLE_DUPLICATE");
  }
  let payment;
  try {
    payment = await Payment.create({
      subscription: subscription?._id || null, student: student._id,
      amount: toPounds(amountMinor), amountMinor, day, date: new Date(`${day}T12:00:00Z`),
      method, monthsCovered, notes, recordedBy: req.user._id, idempotencyKey: key, replaces,
      receiptNo: await nextSequence("receipt"),
    });
  } catch (error) {
    if (key && isDuplicateKey(error)) return { payment: await Payment.findOne({ idempotencyKey: key }).lean(), duplicate: true };
    throw error;
  }
  await audit.record(req.user, {
    action: replaces ? "finance.payment_correct" : "finance.payment_create",
    entity: { type: "student", id: student._id, label: student.fullName },
    summary: `${replaces ? "تصحيح" : "تسجيل"} دفعة ${money(amountMinor)} ج.م — إيصال رقم ${payment.receiptNo}`,
    meta: { paymentId: payment._id, receiptNo: payment.receiptNo, method, day, replaces },
  });
  // إشعار ولي الأمر بالإيصال (بدون ملاحظات داخلية)
  await notify([{
    user: student.parent, type: "finance", key: `payment:${payment._id}`,
    title: `تم تسجيل دفعة لـ${student.fullName.split(" ")[0]}`,
    body: `${money(amountMinor)} ج.م — إيصال رقم ${payment.receiptNo}`,
    link: `/dashboard/children/${student._id}?tab=payments`,
  }]);
  return { payment, duplicate: false };
}
exports.recordPaymentFor = recordPaymentFor;

async function parsePaymentBody(body, settings) {
  const amountMinor = toMinor(body.amount, { label: "المبلغ المدفوع" });
  const day = dayOrToday(body.day || (typeof body.date === "string" ? body.date.slice(0, 10) : undefined), "تاريخ الدفع");
  if (day > today()) throw new AppError("تاريخ الدفع لا يمكن أن يكون في المستقبل", 400);
  const method = text(body.method, 60, "طريقة الدفع") || settings.paymentMethods[0];
  if (!settings.paymentMethods.includes(method)) throw new AppError("طريقة الدفع غير موجودة في الإعدادات", 400);
  return { amountMinor, day, method, notes: text(body.notes, 300, "الملاحظات") };
}

// POST /api/finance/payments { student, amount, day, method, notes, idempotencyKey }
exports.createPayment = catchAsync(async (req, res) => {
  const body = req.body || {};
  const student = await studentWithScope(body.student);
  const settings = await loadSettings();
  const parsed = await parsePaymentBody(body, settings);
  const subscription = await Subscription.findOne({ student: student._id }).lean();
  const { payment, duplicate } = await recordPaymentFor({ req, student, subscription, ...parsed });
  const ledger = await ledgerFor(student._id);
  res.status(duplicate ? 200 : 201).json({ success: true, duplicate, data: { payment: viewPayment(payment), ledger: viewLedger(ledger) } });
});

exports.listPayments = catchAsync(async (req, res) => {
  const { from, to } = parsePeriod(req.query, { defaultDays: 31, maxDays: 366 });
  const filter = { $or: [{ day: { $gte: from, $lte: to } }, { day: { $exists: false }, date: { $gte: new Date(`${from}T00:00:00Z`), $lte: new Date(`${addDays(to, 1)}T00:00:00Z`) } }] };
  const scoped = await studentFilterIds(req.query);
  if (scoped) filter.student = { $in: scoped };
  if (req.query.status === "voided") filter.status = "voided";
  else if (req.query.status !== "all") filter.status = { $ne: "voided" };
  if (typeof req.query.method === "string" && req.query.method) filter.method = req.query.method;
  const payments = (await Payment.find(filter).populate("student", "fullName").populate("recordedBy", "name").sort({ date: -1, createdAt: -1 }).limit(2000).lean())
    .filter((p) => paymentDay(p) >= from && paymentDay(p) <= to);
  const total = payments.filter((p) => (p.status || "active") === "active").reduce((sum, p) => sum + paymentMinor(p), 0);
  res.json({ success: true, results: payments.length, period: { from, to }, total: money(total), data: payments.map((p) => viewPayment(p)) });
});

exports.getReceipt = catchAsync(async (req, res) => {
  const payment = await Payment.findById(assertObjectId(req.params.id)).populate("student", "fullName parent halaqa").populate("recordedBy", "name").lean();
  if (!payment) throw new AppError("الدفعة غير موجودة", 404);
  if (req.user.role === "parent" && (String(payment.student?.parent) !== String(req.user._id) || payment.status === "voided")) throw new AppError("الدفعة غير موجودة", 404);
  if (req.user.role !== "parent" && !hasPermission(req.user, "finance")) throw new AppError("ليس لديك صلاحية", 403);
  const ledger = await ledgerFor(payment.student._id, { asOf: paymentDay(payment) });
  res.json({
    success: true,
    data: {
      center: "مركز واعد",
      receiptNo: payment.receiptNo ?? null,
      day: paymentDay(payment),
      student: payment.student.fullName,
      amount: money(paymentMinor(payment)),
      method: payment.method,
      status: payment.status || "active",
      recordedBy: req.user.role === "parent" ? undefined : payment.recordedBy?.name || null,
      balanceAfter: viewLedger(ledger),
    },
  });
});

async function voidPaymentDoc(req, id, reason, { replacedBy = null } = {}) {
  const payment = await Payment.findOneAndUpdate(
    { _id: assertObjectId(String(id)), status: { $ne: "voided" } },
    { status: "voided", voidedAt: new Date(), voidedBy: req.user._id, voidReason: reason },
    { returnDocument: "after" },
  );
  if (!payment) throw new AppError("الدفعة غير موجودة أو ملغاة بالفعل", 404);
  // الدفعات القديمة كانت تُقدّم موعد التجديد: نرجعه بنفس عدد الشهور
  if (payment.monthsCovered > 0 && payment.subscription) {
    const subscription = await Subscription.findById(payment.subscription);
    if (subscription) {
      subscription.renewalDate = addMonths(subscription.renewalDate, -payment.monthsCovered);
      await subscription.save();
    }
  }
  const student = await Student.findById(payment.student).select("fullName parent").lean();
  await audit.record(req.user, {
    action: "finance.payment_void", entity: { type: "student", id: payment.student, label: student?.fullName },
    summary: `إلغاء دفعة ${money(paymentMinor(payment))} ج.م — إيصال ${payment.receiptNo ?? "قديم"}: ${reason}`,
    meta: { paymentId: payment._id, replacedBy },
  });
  if (student) {
    await notify([{
      user: student.parent, type: "finance", key: `payment_void:${payment._id}`,
      title: `تصحيح في مدفوعات ${student.fullName.split(" ")[0]}`,
      body: `تم إلغاء دفعة ${money(paymentMinor(payment))} ج.م${payment.receiptNo ? ` (إيصال ${payment.receiptNo})` : ""}${replacedBy ? " واستبدالها بدفعة مصححة" : ""}.`,
      link: `/dashboard/children/${payment.student}?tab=payments`,
    }]);
  }
  return payment;
}
exports.voidPaymentDoc = voidPaymentDoc;

exports.voidPayment = catchAsync(async (req, res) => {
  await voidPaymentDoc(req, req.params.id, reasonOf(req.body));
  res.json({ success: true, message: "تم إلغاء الدفعة (السجل محفوظ)" });
});

// تصحيح = دفعة جديدة صحيحة + إلغاء القديمة (مع ربطهما)
exports.correctPayment = catchAsync(async (req, res) => {
  const reason = reasonOf(req.body);
  const old = await Payment.findOne({ _id: assertObjectId(req.params.id), status: { $ne: "voided" } }).lean();
  if (!old) throw new AppError("الدفعة غير موجودة أو ملغاة بالفعل", 404);
  const student = await studentWithScope(String(old.student));
  const settings = await loadSettings();
  const parsed = await parsePaymentBody(req.body || {}, settings);
  const { payment, duplicate } = await recordPaymentFor({ req, student, subscription: old.subscription ? { _id: old.subscription } : null, ...parsed, replaces: old._id });
  if (!duplicate) await voidPaymentDoc(req, old._id, `تصحيح: ${reason}`, { replacedBy: payment._id });
  res.status(201).json({ success: true, data: { payment: viewPayment(payment) } });
});

// ===== المصروفات =====
async function parseExpense(body) {
  const settings = await loadSettings();
  const category = text(body.category, 80, "التصنيف", { required: true });
  if (!settings.expenseCategories.includes(category)) throw new AppError("التصنيف غير موجود في الإعدادات", 400);
  const method = text(body.method, 60, "طريقة الدفع") || settings.paymentMethods[0];
  const day = dayOrToday(body.day);
  if (day > today()) throw new AppError("تاريخ المصروف لا يمكن أن يكون في المستقبل", 400);
  return {
    day, category, method, amountMinor: toMinor(body.amount, { label: "المبلغ" }),
    description: text(body.description, 300, "الوصف"), paidTo: text(body.paidTo, 120, "المستفيد"),
  };
}

async function createExpenseDoc(req, data, replaces) {
  const key = idempotencyKey(req);
  if (key) {
    const prior = await Expense.findOne({ idempotencyKey: key }).lean();
    if (prior) return { expense: prior, duplicate: true };
  }
  try {
    const expense = await Expense.create({ ...data, idempotencyKey: key, replaces, createdBy: req.user._id });
    await audit.record(req.user, { action: replaces ? "finance.expense_correct" : "finance.expense_create", entity: { type: "expense", id: expense._id, label: expense.category }, summary: `${replaces ? "تصحيح" : "تسجيل"} مصروف ${money(expense.amountMinor)} ج.م — ${expense.category}` });
    return { expense, duplicate: false };
  } catch (error) {
    if (key && isDuplicateKey(error)) return { expense: await Expense.findOne({ idempotencyKey: key }).lean(), duplicate: true };
    throw error;
  }
}

const viewExpense = (e) => ({ id: e._id, day: e.day, category: e.category, amount: money(e.amountMinor), description: e.description || null, method: e.method || null, paidTo: e.paidTo || null, status: e.status, voidReason: e.voidReason || null, replaces: e.replaces || null, createdBy: e.createdBy?.name || null });

exports.listExpenses = catchAsync(async (req, res) => {
  const { from, to } = parsePeriod(req.query, { defaultDays: 31, maxDays: 366 });
  const filter = { day: { $gte: from, $lte: to } };
  if (req.query.status !== "all") filter.status = req.query.status === "voided" ? "voided" : "active";
  if (typeof req.query.category === "string" && req.query.category) filter.category = req.query.category;
  const items = await Expense.find(filter).populate("createdBy", "name").sort({ day: -1, createdAt: -1 }).limit(2000).lean();
  const total = items.filter((e) => e.status === "active").reduce((sum, e) => sum + e.amountMinor, 0);
  res.json({ success: true, results: items.length, total: money(total), data: items.map(viewExpense) });
});

exports.createExpense = catchAsync(async (req, res) => {
  const { expense, duplicate } = await createExpenseDoc(req, await parseExpense(req.body || {}));
  res.status(duplicate ? 200 : 201).json({ success: true, duplicate, data: viewExpense(expense) });
});

async function voidExpenseDoc(req, id, reason) {
  const expense = await Expense.findOneAndUpdate({ _id: assertObjectId(String(id)), status: "active" }, { status: "voided", voidedAt: new Date(), voidedBy: req.user._id, voidReason: reason }, { returnDocument: "after" });
  if (!expense) throw new AppError("المصروف غير موجود أو ملغى بالفعل", 404);
  await audit.record(req.user, { action: "finance.expense_void", entity: { type: "expense", id: expense._id, label: expense.category }, summary: `إلغاء مصروف ${money(expense.amountMinor)} ج.م: ${reason}` });
  return expense;
}

exports.voidExpense = catchAsync(async (req, res) => {
  await voidExpenseDoc(req, req.params.id, reasonOf(req.body));
  res.json({ success: true, message: "تم إلغاء المصروف (السجل محفوظ)" });
});

exports.correctExpense = catchAsync(async (req, res) => {
  const reason = reasonOf(req.body);
  const old = await Expense.findOne({ _id: assertObjectId(req.params.id), status: "active" }).lean();
  if (!old) throw new AppError("المصروف غير موجود أو ملغى بالفعل", 404);
  const { expense, duplicate } = await createExpenseDoc(req, await parseExpense(req.body || {}), old._id);
  if (!duplicate) await voidExpenseDoc(req, old._id, `تصحيح: ${reason}`);
  res.status(201).json({ success: true, data: viewExpense(expense) });
});

// ===== مستحقات المعلمين والمشرفين =====
const BASIS_LABELS = {
  fixed_monthly: "مبلغ شهري ثابت", per_session: "لكل جلسة مكتملة", per_hour: "لكل ساعة معتمدة",
  per_student: "لكل طالب نشط", manual: "يدوي",
};

exports.listStaff = catchAsync(async (req, res) => {
  const [users, rules] = await Promise.all([
    User.find({ role: { $in: ["teacher", "supervisor"] }, active: true }).select("name role").sort("name").lean(),
    StaffRule.find().sort({ effectiveFrom: -1, createdAt: -1 }).lean(),
  ]);
  res.json({
    success: true,
    data: users.map((u) => ({
      id: u._id, name: u.name, role: u.role,
      rules: rules.filter((r) => String(r.user) === String(u._id)).map((r) => ({ id: r._id, basis: r.basis, basisLabel: BASIS_LABELS[r.basis], rate: money(r.rateMinor), effectiveFrom: r.effectiveFrom, active: r.active, notes: r.notes || null })),
    })),
  });
});

exports.createStaffRule = catchAsync(async (req, res) => {
  const body = req.body || {};
  const user = await User.findOne({ _id: assertObjectId(body.user, "اختر المعلم أو المشرف"), role: { $in: ["teacher", "supervisor"] } }).lean();
  if (!user) throw new AppError("المعلم أو المشرف غير موجود", 404);
  if (!BASIS_LABELS[body.basis]) throw new AppError("أساس الحساب غير صحيح", 400);
  const rule = await StaffRule.create({
    user: user._id, basis: body.basis, rateMinor: toMinor(body.rate, { label: "القيمة" }),
    effectiveFrom: dayOrToday(body.effectiveFrom, "تاريخ السريان"), notes: text(body.notes, 300, "الملاحظات"), createdBy: req.user._id,
  });
  await audit.record(req.user, { action: "finance.staff_rule", entity: { type: user.role, id: user._id, label: user.name }, summary: `قاعدة مستحقات ${BASIS_LABELS[rule.basis]}: ${money(rule.rateMinor)} ج.م من ${rule.effectiveFrom}` });
  res.status(201).json({ success: true, data: { id: rule._id } });
});

exports.updateStaffRule = catchAsync(async (req, res) => {
  if (typeof req.body?.active !== "boolean") throw new AppError("أرسل حالة القاعدة فقط (لتغيير القيمة أضف قاعدة جديدة بتاريخ سريان)", 400);
  const rule = await StaffRule.findByIdAndUpdate(assertObjectId(req.params.id), { active: req.body.active }, { returnDocument: "after" });
  if (!rule) throw new AppError("القاعدة غير موجودة", 404);
  await audit.record(req.user, { action: "finance.staff_rule", entity: { type: "staff_rule", id: rule._id }, summary: `${rule.active ? "تفعيل" : "إيقاف"} قاعدة مستحقات` });
  res.json({ success: true });
});

// عدد الوحدات حسب الأساس في شهر معين
async function unitsFor(rule, user, periodKey) {
  if (rule.basis === "fixed_monthly") return 1;
  if (["per_hour", "manual"].includes(rule.basis)) return null; // لا نفترض ساعات أو مبلغًا؛ يرسله مسؤول المالية صراحة.
  const field = user.role === "supervisor" ? "supervisor" : "teacher";
  if (rule.basis === "per_session") {
    // جلسات مكتملة سجلها المعلم (أو في حلقات المشرف) خلال الشهر
    const from = `${periodKey}-01`;
    const to = lastDayOf(periodKey);
    if (field === "teacher") return HalaqaReport.countDocuments({ teacher: user._id, day: { $gte: from, $lte: to }, status: { $ne: "open" } });
    const halaqas = await Halaqa.find({ supervisor: user._id }).select("_id").lean();
    return HalaqaReport.countDocuments({ halaqa: { $in: halaqas.map((h) => h._id) }, day: { $gte: from, $lte: to }, status: { $ne: "open" } });
  }
  const halaqas = await Halaqa.find({ [field]: user._id, active: true }).select("_id").lean();
  return Student.countDocuments({ halaqa: { $in: halaqas.map((h) => h._id) }, active: true });
}

const viewPayout = (p) => ({
  id: p._id, user: p.user?.name ? { id: p.user._id, name: p.user.name, role: p.user.role } : p.user, periodKey: p.periodKey,
  basis: p.basis, basisLabel: BASIS_LABELS[p.basis] || null, units: p.units, rate: money(p.rateMinor), base: money(p.baseMinor),
  adjustments: (p.adjustments || []).map((a) => ({ label: a.label, amount: money(a.amountMinor) })),
  net: money(p.netMinor), paid: money(p.paidMinor || 0), remaining: money(Math.max(0, p.netMinor - (p.paidMinor || 0))),
  state: p.state, status: p.status, paidDay: p.paidDay || null, method: p.method || null, voidReason: p.voidReason || null,
});

async function payoutViews(items, { includeVoided = false } = {}) {
  const payments = await StaffPayoutPayment.find({
    payout: { $in: items.map((item) => item._id) },
    ...(includeVoided ? {} : { status: "active" }),
  }).sort({ day: -1, createdAt: -1 }).lean();
  const grouped = new Map();
  payments.forEach((payment) => {
    const key = String(payment.payout);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push({ id: payment._id, day: payment.day, amount: money(payment.amountMinor), method: payment.method, treasury: payment.treasury || null, status: payment.status, voidReason: payment.voidReason || null });
  });
  return items.map((item) => ({ ...viewPayout(item), payments: grouped.get(String(item._id)) || [] }));
}

// POST /api/finance/payouts/compute { periodKey } → مسودات لمن له قاعدة فعالة (لا يكرر الموجود)
exports.computePayouts = catchAsync(async (req, res) => {
  const periodKey = req.body?.periodKey;
  if (typeof periodKey !== "string" || !PERIOD_RE.test(periodKey)) throw new AppError("اختر الشهر (YYYY-MM)", 400);
  const end = lastDayOf(periodKey);
  const rules = await StaffRule.find({ active: true, effectiveFrom: { $lte: end } }).sort({ effectiveFrom: -1, createdAt: -1 }).lean();
  const latest = new Map();
  rules.forEach((rule) => { if (!latest.has(String(rule.user))) latest.set(String(rule.user), rule); });
  const users = await User.find({ _id: { $in: [...latest.keys()] }, active: true }).select("name role").lean();
  let created = 0;
  for (const user of users) {
    const rule = latest.get(String(user._id));
    if (await StaffPayout.exists({ user: user._id, periodKey, status: "active" })) continue;
    let units = await unitsFor(rule, user, periodKey);
    if (units === null) {
      const supplied = req.body?.units?.[String(user._id)];
      if (supplied === undefined) continue;
      if (typeof supplied !== "number" || !Number.isFinite(supplied) || supplied < 0 || supplied > 10000) throw new AppError(`عدد الوحدات غير صحيح لـ ${user.name}`, 400);
      units = supplied;
    }
    const baseMinor = units * rule.rateMinor;
    try {
      await StaffPayout.create({ user: user._id, periodKey, rule: rule._id, basis: rule.basis, units, rateMinor: rule.rateMinor, baseMinor, netMinor: baseMinor, createdBy: req.user._id });
      created += 1;
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
    }
  }
  await audit.record(req.user, { action: "finance.payouts_compute", entity: { type: "finance", label: monthLabel(periodKey) }, summary: `حساب مستحقات الطاقم ${monthLabel(periodKey)}: ${created} مسودة` });
  res.status(201).json({ success: true, data: { created } });
});

exports.listPayouts = catchAsync(async (req, res) => {
  const filter = {};
  if (typeof req.query.periodKey === "string" && PERIOD_RE.test(req.query.periodKey)) filter.periodKey = req.query.periodKey;
  if (req.query.status !== "all") filter.status = "active";
  const items = await StaffPayout.find(filter).populate("user", "name role").sort({ periodKey: -1, createdAt: -1 }).limit(1000).lean();
  res.json({ success: true, data: await payoutViews(items, { includeVoided: req.query.status === "all" }) });
});

// المعلم أو المشرف يرى حسابه فقط، ولا يحتاج صلاحية finance.
exports.myPayouts = catchAsync(async (req, res) => {
  const items = await StaffPayout.find({ user: req.user._id, status: "active" }).sort({ periodKey: -1 }).limit(120).lean();
  res.json({ success: true, data: await payoutViews(items) });
});

exports.getPayoutReceipt = catchAsync(async (req, res) => {
  const payment = await StaffPayoutPayment.findOne({ _id: assertObjectId(req.params.paymentId), status: "active" }).populate("user", "name role").populate("createdBy", "name").lean();
  if (!payment) throw new AppError("سند الصرف غير موجود", 404);
  if (!hasPermission(req.user, "finance") && String(payment.user._id) !== String(req.user._id)) throw new AppError("ليس لديك صلاحية", 403);
  const payout = await StaffPayout.findById(payment.payout).lean();
  res.json({ success: true, data: {
    receiptNo: `PAY-${String(payment._id).slice(-8).toUpperCase()}`, paymentId: payment._id,
    beneficiary: { id: payment.user._id, name: payment.user.name, role: payment.user.role },
    periodKey: payout?.periodKey, day: payment.day, amount: money(payment.amountMinor), method: payment.method,
    treasury: payment.treasury || null, recordedBy: payment.createdBy?.name || null,
  } });
});

exports.updatePayout = catchAsync(async (req, res) => {
  const payout = await StaffPayout.findOne({ _id: assertObjectId(req.params.id), status: "active" });
  if (!payout) throw new AppError("المستحق غير موجود", 404);
  if (payout.state !== "draft") throw new AppError("لا يمكن تعديل مستحق بعد اعتماده", 400);
  const list = req.body?.adjustments;
  if (!Array.isArray(list) || list.length > 10) throw new AppError("التسويات غير صحيحة", 400);
  const adjustments = list.map((a) => {
    const minor = toMinor(String(a?.amount ?? "").replace(/^-/, ""), { label: "قيمة التسوية" });
    return { label: text(a?.label, 120, "سبب التسوية", { required: true }), amountMinor: String(a?.amount).trim().startsWith("-") ? -minor : minor };
  });
  const net = payout.baseMinor + adjustments.reduce((sum, a) => sum + a.amountMinor, 0);
  if (net < 0) throw new AppError("صافي المستحق لا يمكن أن يكون سالبًا", 400);
  const before = payout.toObject();
  payout.adjustments = adjustments;
  payout.netMinor = net;
  await payout.save();
  await audit.record(req.user, { action: "finance.payout_adjust", entity: { type: "payout", id: payout._id }, summary: `تسويات مستحق ${payout.periodKey}: الصافي ${money(net)} ج.م`, changes: audit.diff(before, payout.toObject(), ["adjustments", "netMinor"]) });
  res.json({ success: true });
});

async function transitionPayout(req, id, from, update, summary) {
  const payout = await StaffPayout.findOneAndUpdate({ _id: assertObjectId(id), status: "active", state: from }, update, { returnDocument: "after" }).populate("user", "name role");
  if (!payout) throw new AppError("لا يمكن تنفيذ العملية على هذا المستحق في حالته الحالية", 400);
  await audit.record(req.user, { action: `finance.payout_${update.state || "void"}`, entity: { type: payout.user.role, id: payout.user._id, label: payout.user.name }, summary: `${summary} ${monthLabel(payout.periodKey)}: ${money(payout.netMinor)} ج.م` });
  return payout;
}

exports.approvePayout = catchAsync(async (req, res) => {
  await transitionPayout(req, req.params.id, "draft", { state: "approved", approvedBy: req.user._id }, "اعتماد مستحق");
  res.json({ success: true });
});

exports.payPayout = catchAsync(async (req, res) => {
  const settings = await loadSettings();
  const method = text(req.body?.method, 60, "طريقة الصرف") || settings.paymentMethods[0];
  const day = dayOrToday(req.body?.day, "تاريخ الصرف");
  if (day > today()) throw new AppError("تاريخ الصرف لا يمكن أن يكون في المستقبل", 400);
  const key = idempotencyKey(req);
  if (!key) throw new AppError("مفتاح منع التكرار مطلوب للصرف", 400);
  const payout = await StaffPayout.findOne({ _id: assertObjectId(req.params.id), status: "active", state: { $in: ["approved", "partial"] } }).populate("user", "name role");
  if (!payout) throw new AppError("لا يمكن الصرف على هذا المستحق في حالته الحالية", 400);
  const remaining = payout.netMinor - (payout.paidMinor || 0);
  const amountMinor = req.body?.amount === undefined ? remaining : toMinor(req.body.amount, { label: "قيمة الصرف" });
  if (amountMinor > remaining) throw new AppError("قيمة الصرف أكبر من المتبقي", 400);
  let payment;
  try {
    payment = await StaffPayoutPayment.create({ payout: payout._id, user: payout.user._id, amountMinor, day, method, treasury: text(req.body?.treasury, 80, "الخزينة"), idempotencyKey: key, createdBy: req.user._id });
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    payment = await StaffPayoutPayment.findOne({ idempotencyKey: key });
    if (String(payment.payout) !== String(payout._id)) throw new AppError("مفتاح منع التكرار مستخدم لعملية أخرى", 409);
    return res.json({ success: true, duplicate: true, data: { paymentId: payment._id } });
  }
  payout.paidMinor = (payout.paidMinor || 0) + amountMinor;
  payout.state = payout.paidMinor === payout.netMinor ? "paid" : "partial";
  payout.paidDay = day; payout.method = method;
  await payout.save();
  await audit.record(req.user, { action: "finance.payout_pay", entity: { type: payout.user.role, id: payout.user._id, label: payout.user.name }, summary: `صرف ${money(amountMinor)} ج.م من مستحق ${monthLabel(payout.periodKey)} (${payout.state === "paid" ? "كامل" : "جزئي"})` });
  res.status(201).json({ success: true, data: { paymentId: payment._id, ...viewPayout(payout) } });
});

exports.voidPayoutPayment = catchAsync(async (req, res) => {
  const reason = reasonOf(req.body);
  const payment = await StaffPayoutPayment.findOneAndUpdate(
    { _id: assertObjectId(req.params.paymentId), status: "active" },
    { status: "voided", voidedAt: new Date(), voidedBy: req.user._id, voidReason: reason }, { returnDocument: "after" },
  );
  if (!payment) throw new AppError("دفعة الصرف غير موجودة أو ملغاة", 404);
  const paid = await StaffPayoutPayment.aggregate([{ $match: { payout: payment.payout, status: "active" } }, { $group: { _id: null, total: { $sum: "$amountMinor" } } }]);
  const paidMinor = paid[0]?.total || 0;
  const payout = await StaffPayout.findById(payment.payout);
  if (payout) { payout.paidMinor = paidMinor; payout.state = paidMinor === 0 ? "approved" : paidMinor >= payout.netMinor ? "paid" : "partial"; await payout.save(); }
  await audit.record(req.user, { action: "finance.payout_payment_void", entity: { type: "payout_payment", id: payment._id }, summary: `عكس دفعة راتب ${money(payment.amountMinor)} ج.م: ${reason}` });
  res.json({ success: true, data: payout ? viewPayout(payout) : null });
});

exports.bulkPayPayouts = catchAsync(async (req, res) => {
  if (!Array.isArray(req.body?.items) || !req.body.items.length || req.body.items.length > 100) throw new AppError("قائمة الصرف غير صحيحة", 400);
  const results = [];
  for (const item of req.body.items) {
    if (!item?.idempotencyKey || !KEY_RE.test(item.idempotencyKey)) throw new AppError("مفتاح منع التكرار مطلوب لكل عملية", 400);
    const payout = await StaffPayout.findOne({ _id: assertObjectId(item.id), status: "active", state: { $in: ["approved", "partial"] } });
    if (!payout) { results.push({ id: item.id, success: false, reason: "invalid_state" }); continue; }
    const remaining = payout.netMinor - (payout.paidMinor || 0);
    const amountMinor = item.amount === undefined ? remaining : toMinor(item.amount, { label: "قيمة الصرف" });
    if (amountMinor > remaining) { results.push({ id: item.id, success: false, reason: "exceeds_remaining" }); continue; }
    let payment;
    try {
      payment = await StaffPayoutPayment.create({ payout: payout._id, user: payout.user, amountMinor,
        day: dayOrToday(item.day || req.body.day, "تاريخ الصرف"), method: text(item.method || req.body.method, 60, "طريقة الصرف", { required: true }),
        treasury: text(item.treasury || req.body.treasury, 80, "الخزينة"), idempotencyKey: item.idempotencyKey, createdBy: req.user._id });
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      payment = await StaffPayoutPayment.findOne({ idempotencyKey: item.idempotencyKey });
      results.push({ id: item.id, success: true, duplicate: true, paymentId: payment._id }); continue;
    }
    payout.paidMinor = (payout.paidMinor || 0) + amountMinor;
    payout.state = payout.paidMinor === payout.netMinor ? "paid" : "partial";
    payout.paidDay = payment.day; payout.method = payment.method; await payout.save();
    results.push({ id: item.id, success: true, paymentId: payment._id });
  }
  await audit.record(req.user, { action: "finance.payout_bulk_pay", entity: { type: "finance", label: "صرف جماعي" }, summary: `صرف جماعي: ${results.filter((r) => r.success).length} عملية` });
  res.status(201).json({ success: true, data: results });
});

exports.voidPayout = catchAsync(async (req, res) => {
  const reason = reasonOf(req.body);
  const payout = await StaffPayout.findOneAndUpdate({ _id: assertObjectId(req.params.id), status: "active", paidMinor: { $in: [0, null] } }, { status: "voided", voidedAt: new Date(), voidedBy: req.user._id, voidReason: reason }, { returnDocument: "after" });
  if (!payout) throw new AppError("المستحق غير موجود أو ملغى", 404);
  await audit.record(req.user, { action: "finance.payout_void", entity: { type: "payout", id: payout._id }, summary: `إلغاء مستحق ${payout.periodKey} (${money(payout.netMinor)} ج.م): ${reason}` });
  res.json({ success: true });
});

// ===== الخزينة =====
async function movements(from, to, { scopedStudents = null } = {}) {
  const dayRange = { $gte: from, $lte: to };
  const paymentFilter = {
    status: { $ne: "voided" },
    $or: [{ day: dayRange }, { day: { $exists: false }, date: { $gte: new Date(`${addDays(from, -1)}T00:00:00Z`), $lte: new Date(`${addDays(to, 1)}T23:59:59Z`) } }],
  };
  if (scopedStudents) paymentFilter.student = { $in: scopedStudents };
  const [payments, expenses, payouts, entries] = await Promise.all([
    Payment.find(paymentFilter).lean(),
    scopedStudents ? [] : Expense.find({ status: "active", day: dayRange }).lean(),
    scopedStudents ? [] : StaffPayoutPayment.find({ status: "active", day: dayRange }).lean(),
    scopedStudents ? [] : TreasuryEntry.find({ status: "active", day: dayRange }).lean(),
  ]);
  return { payments: payments.filter((p) => paymentDay(p) >= from && paymentDay(p) <= to), expenses, payouts, entries };
}

function cashSummary({ payments, expenses, payouts, entries }) {
  const sum = (list, fn) => list.reduce((total, item) => total + fn(item), 0);
  const collected = sum(payments, paymentMinor);
  const spent = sum(expenses, (e) => e.amountMinor);
  const paidStaff = sum(payouts, (p) => p.amountMinor);
  const manualIn = sum(entries.filter((e) => e.amountMinor > 0), (e) => e.amountMinor);
  const manualOut = -sum(entries.filter((e) => e.amountMinor < 0), (e) => e.amountMinor);
  return { collected, spent, paidStaff, manualIn, manualOut, net: collected + manualIn - spent - paidStaff - manualOut };
}

const EPOCH = "2000-01-01";

exports.getTreasury = catchAsync(async (req, res) => {
  const { from, to } = parsePeriod(req.query, { defaultDays: 31, maxDays: 3660 });
  const [before, during] = await Promise.all([movements(EPOCH, addDays(from, -1)), movements(from, to)]);
  const opening = cashSummary(before).net;
  const cash = cashSummary(during);
  const byMethod = {};
  during.payments.forEach((p) => { byMethod[p.method || "—"] = (byMethod[p.method || "—"] || 0) + paymentMinor(p); });
  during.expenses.forEach((e) => { byMethod[e.method || "—"] = (byMethod[e.method || "—"] || 0) - e.amountMinor; });
  during.payouts.forEach((p) => { byMethod[p.method || "—"] = (byMethod[p.method || "—"] || 0) - p.amountMinor; });
  const entries = await TreasuryEntry.find({ day: { $gte: from, $lte: to } }).populate("createdBy", "name").sort({ day: -1 }).lean();
  res.json({
    success: true,
    data: {
      period: { from, to },
      opening: money(opening),
      inflow: money(cash.collected + cash.manualIn),
      outflow: money(cash.spent + cash.paidStaff + cash.manualOut),
      closing: money(opening + cash.net),
      breakdown: { collected: money(cash.collected), manualIn: money(cash.manualIn), expenses: money(cash.spent), staff: money(cash.paidStaff), manualOut: money(cash.manualOut) },
      byMethod: Object.entries(byMethod).map(([method, minor]) => ({ method, net: money(minor) })),
      entries: entries.map((e) => ({ id: e._id, day: e.day, kind: e.kind, amount: money(e.amountMinor), note: e.note || null, status: e.status, voidReason: e.voidReason || null, createdBy: e.createdBy?.name || null })),
    },
  });
});

exports.createTreasuryEntry = catchAsync(async (req, res) => {
  const body = req.body || {};
  if (!["opening", "deposit", "withdrawal", "adjustment"].includes(body.kind)) throw new AppError("نوع الحركة غير صحيح", 400);
  const raw = String(body.amount ?? "").trim();
  const negative = body.kind === "withdrawal" || (body.kind === "adjustment" && raw.startsWith("-"));
  const minor = toMinor(raw.replace(/^-/, ""), { label: "المبلغ" });
  const entry = await TreasuryEntry.create({
    day: dayOrToday(body.day), kind: body.kind, amountMinor: negative ? -minor : minor,
    note: text(body.note, 300, "البيان", { required: true }), createdBy: req.user._id,
  });
  await audit.record(req.user, { action: "finance.treasury_entry", entity: { type: "treasury", id: entry._id, label: entry.kind }, summary: `حركة خزينة (${entry.kind}) ${money(entry.amountMinor)} ج.م: ${entry.note}` });
  res.status(201).json({ success: true, data: { id: entry._id } });
});

exports.voidTreasuryEntry = catchAsync(async (req, res) => {
  const reason = reasonOf(req.body);
  const entry = await TreasuryEntry.findOneAndUpdate({ _id: assertObjectId(req.params.id), status: "active" }, { status: "voided", voidedAt: new Date(), voidedBy: req.user._id, voidReason: reason }, { returnDocument: "after" });
  if (!entry) throw new AppError("الحركة غير موجودة أو ملغاة", 404);
  await audit.record(req.user, { action: "finance.treasury_void", entity: { type: "treasury", id: entry._id }, summary: `إلغاء حركة خزينة ${money(entry.amountMinor)} ج.م: ${reason}` });
  res.json({ success: true });
});

// ===== التقارير =====
// GET /api/finance/reports?from&to&halaqa&program&student
// المستحَق (accrued) = مستحقات تاريخ استحقاقها في الفترة. المحصَّل = دفعات فعلية في الفترة. لا يُعتبر الاشتراك إيرادًا محصلًا.
async function buildReport(query) {
  const { from, to } = parsePeriod(query, { defaultDays: 31, maxDays: 731 });
  const scoped = await studentFilterIds(query);
  const chargeFilter = { status: "active", dueDay: { $gte: from, $lte: to } };
  if (scoped) chargeFilter.student = { $in: scoped };
  const [charges, flows] = await Promise.all([Charge.find(chargeFilter).lean(), movements(from, to, { scopedStudents: scoped })]);
  const cash = cashSummary(flows);
  const months = new Map();
  const bucket = (key) => {
    if (!months.has(key)) months.set(key, { accrued: 0, discounts: 0, collected: 0, expenses: 0, staff: 0 });
    return months.get(key);
  };
  charges.forEach((c) => { const b = bucket(c.dueDay.slice(0, 7)); b.accrued += c.netMinor; b.discounts += c.grossMinor - c.netMinor; });
  flows.payments.forEach((p) => { bucket(paymentDay(p).slice(0, 7)).collected += paymentMinor(p); });
  flows.expenses.forEach((e) => { bucket(e.day.slice(0, 7)).expenses += e.amountMinor; });
  flows.payouts.forEach((p) => { bucket(p.day.slice(0, 7)).staff += p.amountMinor; });
  const byCategory = {};
  flows.expenses.forEach((e) => { byCategory[e.category] = (byCategory[e.category] || 0) + e.amountMinor; });
  const byMethod = {};
  flows.payments.forEach((p) => { byMethod[p.method || "—"] = (byMethod[p.method || "—"] || 0) + paymentMinor(p); });
  const discountsByKind = {};
  charges.forEach((c) => (c.discounts || []).forEach((d) => { discountsByKind[d.label] = (discountsByKind[d.label] || 0) + d.amountMinor; }));

  // المتأخرات كما في نهاية الفترة لطلاب النطاق
  const studentIds = scoped || (await Student.find({ active: true }).select("_id").lean()).map((s) => s._id);
  const ledgers = await ledgersFor(studentIds, { asOf: to });
  let outstanding = 0; let overdue = 0; let credit = 0;
  ledgers.forEach((l) => { outstanding += l.dueMinor; overdue += l.overdueMinor; credit += l.creditMinor; });

  const accrued = charges.reduce((sum, c) => sum + c.netMinor, 0);
  return {
      period: { from, to },
      scoped: Boolean(scoped),
      totals: {
        accrued: money(accrued), discounts: money(charges.reduce((sum, c) => sum + c.grossMinor - c.netMinor, 0)),
        collected: money(cash.collected), expenses: money(cash.spent), staff: money(cash.paidStaff),
        netCash: scoped ? null : money(cash.collected - cash.spent - cash.paidStaff + cash.manualIn - cash.manualOut),
        outstanding: money(outstanding), overdue: money(overdue), credit: money(credit),
        collectionRate: accrued ? Math.round((Math.min(cash.collected, accrued) / accrued) * 100) : null,
      },
      months: [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, b]) => ({ month, label: monthLabel(month), accrued: money(b.accrued), discounts: money(b.discounts), collected: money(b.collected), expenses: money(b.expenses), staff: money(b.staff), net: money(b.collected - b.expenses - b.staff) })),
      byCategory: Object.entries(byCategory).map(([category, minor]) => ({ category, amount: money(minor) })),
      byMethod: Object.entries(byMethod).map(([method, minor]) => ({ method, amount: money(minor) })),
      discounts: Object.entries(discountsByKind).map(([label, minor]) => ({ label, amount: money(minor) })),
  };
}

exports.getReport = catchAsync(async (req, res) => {
  res.json({ success: true, data: await buildReport(req.query) });
});

// لوحة ملخصة: الشهر الحالي
exports.getOverview = catchAsync(async (req, res) => {
  const end = today();
  res.json({ success: true, data: await buildReport({ from: `${end.slice(0, 8)}01`, to: end }) });
});

module.exports.helpers = { monthLabel, viewLedger, CYCLE_LABELS, buildReport };
