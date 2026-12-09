const Student = require("../models/studentModel");
const Subscription = require("../models/subscriptionModel");
const Payment = require("../models/paymentModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { addMonths, summarizeSubscription } = require("../utils/subscriptionStatus");
const { toParentSubscription } = require("../utils/parentView");
const { assertObjectId } = require("../utils/validation");

const STATUSES = ["active", "due", "overdue", "suspended", "expired"];

const findStudentFor = async (user, studentId) => {
  const filter = { _id: assertObjectId(studentId) };
  if (user.role === "parent") Object.assign(filter, { parent: user._id, active: true });
  const student = await Student.findOne(filter);
  if (!student) throw new AppError("الطالب غير موجود أو ليس لديك صلاحية", 404);
  return student;
};

const loadSummary = async (subscription) => {
  if (!subscription) return null;
  const payments = await Payment.find({ subscription: subscription._id }).sort("-date");
  return summarizeSubscription(subscription, payments);
};

const pick = (body, fields) => fields.reduce((result, field) => {
  if (body[field] !== undefined) result[field] = body[field];
  return result;
}, {});

// GET /api/subscriptions?status=due  (إدارة)
exports.getSubscriptions = catchAsync(async (req, res) => {
  const subscriptions = await Subscription.find()
    .populate({ path: "student", select: "fullName halaqa active", populate: { path: "halaqa", select: "name" } })
    .sort("renewalDate");
  const now = new Date();
  let data = subscriptions
    .filter((item) => item.student)
    .map((item) => ({
      ...summarizeSubscription(item, [], now),
      student: { id: item.student._id, name: item.student.fullName, circle: item.student.halaqa?.name || null },
    }));
  if (STATUSES.includes(req.query.status)) data = data.filter((item) => item.status === req.query.status);
  res.json({ success: true, results: data.length, data });
});

// GET /api/students/:id/subscription  (إدارة أو ولي الأمر لابنه)
exports.getStudentSubscription = catchAsync(async (req, res) => {
  const student = await findStudentFor(req.user, req.params.id);
  const subscription = await Subscription.findOne({ student: student._id });
  const summary = await loadSummary(subscription);
  // ولي الأمر لا يرى ملاحظات الإدارة على الاشتراك والدفعات
  res.json({ success: true, data: req.user.role === "parent" ? toParentSubscription(summary) : summary });
});

// PUT /api/students/:id/subscription  (إدارة) — إنشاء أو تعديل
exports.upsertStudentSubscription = catchAsync(async (req, res) => {
  const student = await findStudentFor(req.user, req.params.id);
  const updates = pick(req.body, ["plan", "amount", "discount", "startDate", "renewalDate", "state", "notes"]);
  let subscription = await Subscription.findOne({ student: student._id });

  if (!subscription) {
    const startDate = updates.startDate ? new Date(updates.startDate) : new Date();
    subscription = new Subscription({
      student: student._id,
      renewalDate: startDate,
      ...updates,
      startDate,
    });
  } else {
    subscription.set(updates);
  }

  await subscription.save();
  res.status(200).json({ success: true, data: await loadSummary(subscription) });
});

// POST /api/students/:id/subscription/payments  (إدارة) — تسجيل دفعة وتمديد موعد التجديد
exports.recordPayment = catchAsync(async (req, res) => {
  const student = await findStudentFor(req.user, req.params.id);
  const subscription = await Subscription.findOne({ student: student._id });
  if (!subscription) throw new AppError("أنشئ اشتراكًا للطالب أولاً", 400);

  const monthsCovered = req.body.monthsCovered === undefined ? 1 : Number(req.body.monthsCovered);
  if (!Number.isInteger(monthsCovered) || monthsCovered < 0 || monthsCovered > 12) {
    throw new AppError("عدد الشهور يجب أن يكون من 0 إلى 12", 400);
  }

  await Payment.create({
    subscription: subscription._id,
    student: student._id,
    amount: req.body.amount,
    date: req.body.date || new Date(),
    method: req.body.method,
    monthsCovered,
    notes: req.body.notes,
    recordedBy: req.user._id,
  });

  if (monthsCovered > 0) {
    subscription.renewalDate = addMonths(subscription.renewalDate, monthsCovered);
    await subscription.save();
  }

  res.status(201).json({ success: true, data: await loadSummary(subscription) });
});

// DELETE /api/students/:id/subscription/payments/:paymentId  (إدارة) — إلغاء دفعة مسجلة بالخطأ
exports.deletePayment = catchAsync(async (req, res) => {
  const student = await findStudentFor(req.user, req.params.id);
  const payment = await Payment.findOne({ _id: assertObjectId(req.params.paymentId), student: student._id });
  if (!payment) throw new AppError("الدفعة غير موجودة", 404);

  const subscription = await Subscription.findById(payment.subscription);
  await payment.deleteOne();
  if (subscription && payment.monthsCovered > 0) {
    subscription.renewalDate = addMonths(subscription.renewalDate, -payment.monthsCovered);
    await subscription.save();
  }

  res.json({ success: true, data: await loadSummary(subscription) });
});
