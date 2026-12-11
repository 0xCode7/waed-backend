// واجهة الاشتراك القديمة (لكل طالب) — باقية للتوافق، ومبنية الآن على الدفتر المالي:
// المبالغ بالقروش، الدفعات لا تُحذف نهائيًا (إلغاء بسبب)، منع التكرار، وسجل تدقيق لكل عملية.
const Student = require("../models/studentModel");
const Subscription = require("../models/subscriptionModel");
const Payment = require("../models/paymentModel");
const { FeePlan } = require("../models/financeModels");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const audit = require("../utils/audit");
const { addMonths, summarizeSubscription } = require("../utils/subscriptionStatus");
const { toParentSubscription } = require("../utils/parentView");
const { assertObjectId } = require("../utils/validation");
const { toMinor, toPounds, percentToBp } = require("../utils/money");
const { today, dayOf } = require("../utils/dates");
const { ledgersFor, ledgerFor, loadSettings } = require("../utils/financeLedger");
const { hasPermission } = require("./authController");
const finance = require("./financeController");

const STATUSES = ["active", "due", "overdue", "suspended", "expired"];
const CYCLES = ["monthly", "quarterly", "yearly", "once"];

const findStudentFor = async (user, studentId) => {
  const filter = { _id: assertObjectId(studentId) };
  if (user.role === "parent") Object.assign(filter, { parent: user._id, active: true });
  else if (!hasPermission(user, "finance")) throw new AppError("ليس لديك صلاحية", 403);
  const student = await Student.findOne(filter);
  if (!student) throw new AppError("الطالب غير موجود أو ليس لديك صلاحية", 404);
  return student;
};

const loadSummary = async (subscription) => {
  if (!subscription) return null;
  const [payments, ledger] = await Promise.all([
    Payment.find({ subscription: subscription._id }).sort("-date"),
    ledgerFor(subscription.student),
  ]);
  return summarizeSubscription(subscription, payments, new Date(), ledger);
};

// GET /api/admin/subscriptions?status=due  (إدارة)
exports.getSubscriptions = catchAsync(async (req, res) => {
  const subscriptions = await Subscription.find()
    .populate({ path: "student", select: "fullName halaqa active", populate: { path: "halaqa", select: "name" } })
    .sort("renewalDate");
  const valid = subscriptions.filter((item) => item.student);
  const ids = valid.map((item) => item.student._id);
  const [ledgers, payments] = await Promise.all([
    ledgersFor(ids),
    Payment.find({ student: { $in: ids }, status: { $ne: "voided" } }).sort("-date").lean(),
  ]);
  const now = new Date();
  let data = valid.map((item) => ({
    ...summarizeSubscription(item, payments.filter((p) => String(p.student) === String(item.student._id)), now, ledgers.get(String(item.student._id))),
    student: { id: item.student._id, name: item.student.fullName, circle: item.student.halaqa?.name || null },
  })).map(({ history, ...rest }) => rest);
  if (STATUSES.includes(req.query.status)) data = data.filter((item) => item.status === req.query.status);
  res.json({ success: true, results: data.length, data });
});

// GET /api/students/:id/subscription  (المالية أو ولي الأمر لابنه)
exports.getStudentSubscription = catchAsync(async (req, res) => {
  const student = await findStudentFor(req.user, req.params.id);
  const subscription = await Subscription.findOne({ student: student._id });
  const summary = await loadSummary(subscription);
  // ولي الأمر لا يرى ملاحظات الإدارة على الاشتراك والدفعات
  res.json({ success: true, data: req.user.role === "parent" ? toParentSubscription(summary) : summary });
});

function parseUpdates(body) {
  const updates = {};
  if (body.plan !== undefined) updates.plan = typeof body.plan === "string" ? body.plan.trim().slice(0, 80) || "اشتراك شهري" : "اشتراك شهري";
  if (body.amount !== undefined) {
    updates.amountMinor = toMinor(body.amount, { label: "قيمة الاشتراك", allowZero: true });
    updates.amount = toPounds(updates.amountMinor);
  }
  if (body.discount !== undefined) {
    const percent = percentToBp(body.discount?.percent || 0, "نسبة الخصم") / 100;
    updates.discount = { label: typeof body.discount?.label === "string" ? body.discount.label.trim().slice(0, 80) : undefined, percent };
  }
  if (body.exemption !== undefined) {
    const percent = percentToBp(body.exemption?.percent || 0, "نسبة الإعفاء") / 100;
    const reason = typeof body.exemption?.reason === "string" ? body.exemption.reason.trim().slice(0, 200) : "";
    if (percent > 0 && !reason) throw new AppError("اكتب سبب الإعفاء", 400);
    updates.exemption = { percent, reason: percent ? reason : undefined };
  }
  if (body.fixedDiscount !== undefined) updates.fixedDiscountMinor = body.fixedDiscount ? toMinor(body.fixedDiscount, { label: "الخصم الثابت" }) : 0;
  if (body.cycle !== undefined) {
    if (!CYCLES.includes(body.cycle)) throw new AppError("دورية الاشتراك غير صحيحة", 400);
    updates.cycle = body.cycle;
  }
  ["startDate", "renewalDate"].forEach((field) => {
    if (body[field] === undefined) return;
    const date = new Date(body[field]);
    if (Number.isNaN(date.getTime())) throw new AppError("التاريخ غير صحيح", 400);
    updates[field] = date;
  });
  if (body.state !== undefined) {
    if (!["active", "suspended", "expired"].includes(body.state)) throw new AppError("حالة الاشتراك غير صحيحة", 400);
    updates.state = body.state;
  }
  if (body.notes !== undefined) updates.notes = typeof body.notes === "string" ? body.notes.trim().slice(0, 500) : "";
  return updates;
}

const AUDIT_FIELDS = ["plan", "amountMinor", "discount", "exemption", "fixedDiscountMinor", "cycle", "startDate", "renewalDate", "state", "feePlan"];

// PUT /api/students/:id/subscription  (المالية) — إنشاء أو تعديل. التعديل لا يغير المستحقات المولدة سابقًا.
exports.upsertStudentSubscription = catchAsync(async (req, res) => {
  const student = await findStudentFor(req.user, req.params.id);
  const body = req.body || {};
  const updates = parseUpdates(body);
  if (body.feePlan !== undefined) {
    if (body.feePlan) {
      const plan = await FeePlan.findOne({ _id: assertObjectId(body.feePlan, "خطة الرسوم غير صحيحة"), active: true }).lean();
      if (!plan) throw new AppError("خطة الرسوم غير موجودة", 404);
      updates.feePlan = plan._id;
      if (body.amount === undefined) { updates.amountMinor = plan.amountMinor; updates.amount = toPounds(plan.amountMinor); }
      if (body.cycle === undefined) updates.cycle = plan.cycle;
      if (body.plan === undefined) updates.plan = plan.name;
    } else updates.feePlan = null;
  }
  let subscription = await Subscription.findOne({ student: student._id });
  const before = subscription ? subscription.toObject() : null;
  if (!subscription) {
    if (updates.amountMinor === undefined) throw new AppError("قيمة الاشتراك مطلوبة", 400);
    const startDate = updates.startDate || new Date();
    subscription = new Subscription({ student: student._id, renewalDate: startDate, ...updates, startDate });
  } else {
    subscription.set(updates);
  }
  await subscription.save();
  await audit.record(req.user, {
    action: before ? "finance.subscription_update" : "finance.subscription_create",
    entity: { type: "student", id: student._id, label: student.fullName },
    summary: `${before ? "تعديل" : "إنشاء"} اشتراك ${student.fullName}`,
    changes: audit.diff(before || {}, subscription.toObject(), AUDIT_FIELDS),
  });
  res.status(200).json({ success: true, data: await loadSummary(subscription) });
});

// POST /api/students/:id/subscription/payments  (المالية) — تسجيل دفعة وتمديد موعد التجديد بعدد الشهور
exports.recordPayment = catchAsync(async (req, res) => {
  const student = await findStudentFor(req.user, req.params.id);
  const subscription = await Subscription.findOne({ student: student._id });
  if (!subscription) throw new AppError("أنشئ اشتراكًا للطالب أولاً", 400);

  const body = req.body || {};
  const monthsCovered = body.monthsCovered === undefined ? 1 : Number(body.monthsCovered);
  if (!Number.isInteger(monthsCovered) || monthsCovered < 0 || monthsCovered > 12) {
    throw new AppError("عدد الشهور يجب أن يكون من 0 إلى 12", 400);
  }
  const settings = await loadSettings();
  const amountMinor = toMinor(body.amount, { label: "المبلغ المدفوع" });
  const day = body.date ? dayOf(new Date(body.date)) : today();
  if (day > today()) throw new AppError("تاريخ الدفع لا يمكن أن يكون في المستقبل", 400);
  const method = typeof body.method === "string" && body.method.trim() ? body.method.trim().slice(0, 60) : settings.paymentMethods[0];

  const { duplicate } = await finance.recordPaymentFor({
    req, student, subscription, amountMinor, day, method, monthsCovered,
    notes: typeof body.notes === "string" ? body.notes.trim().slice(0, 300) : undefined,
  });
  // التمديد مرة واحدة فقط (إعادة الطلب بنفس المفتاح لا تمدد مرة أخرى)
  if (!duplicate && monthsCovered > 0) {
    subscription.renewalDate = addMonths(subscription.renewalDate, monthsCovered);
    await subscription.save();
  }
  res.status(duplicate ? 200 : 201).json({ success: true, duplicate, data: await loadSummary(subscription) });
});

// DELETE /api/students/:id/subscription/payments/:paymentId  (المالية) — إلغاء دفعة مسجلة بالخطأ.
// لا حذف نهائي: السجل يبقى ملغى بسببه ويظهر في سجل التدقيق.
exports.deletePayment = catchAsync(async (req, res) => {
  const student = await findStudentFor(req.user, req.params.id);
  const payment = await Payment.findOne({ _id: assertObjectId(req.params.paymentId), student: student._id }).lean();
  if (!payment) throw new AppError("الدفعة غير موجودة", 404);
  const reason = typeof req.body?.reason === "string" && req.body.reason.trim() ? req.body.reason.trim().slice(0, 300) : "إلغاء دفعة مسجلة بالخطأ";
  await finance.voidPaymentDoc(req, payment._id, reason);
  const subscription = await Subscription.findById(payment.subscription);
  res.json({ success: true, data: await loadSummary(subscription) });
});
