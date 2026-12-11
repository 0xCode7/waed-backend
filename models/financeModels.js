// موديلات الدفتر المالي. كل المبالغ بالقروش (أعداد صحيحة). لا حذف نهائي لأي سجل مالي: الإلغاء status=voided مع السبب.
const mongoose = require("mongoose");

const { ObjectId } = mongoose.Schema.Types;
const DAY = { type: String, match: /^\d{4}-\d{2}-\d{2}$/ };
const voidFields = {
  status: { type: String, enum: ["active", "voided"], default: "active" },
  voidedAt: Date,
  voidedBy: { type: ObjectId, ref: "User" },
  voidReason: { type: String, trim: true, maxlength: 300 },
};

// خطة رسوم (اشتراك أو رسوم برنامج) — تختار منها الإدارة عند إنشاء الاشتراك
const feePlanSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  amountMinor: { type: Number, required: true, min: 0 },
  cycle: { type: String, enum: ["monthly", "quarterly", "yearly", "once"], default: "monthly" },
  program: { type: ObjectId, ref: "Program", default: null },
  active: { type: Boolean, default: true },
  notes: { type: String, trim: true, maxlength: 300 },
}, { timestamps: true });

// مستحق على طالب لفترة. الأرقام لقطة وقت الإنشاء: تعديل الاشتراك لاحقًا لا يغير المستحقات التاريخية.
const chargeSchema = new mongoose.Schema({
  student: { type: ObjectId, ref: "Student", required: true },
  subscription: { type: ObjectId, ref: "Subscription", default: null },
  feePlan: { type: ObjectId, ref: "FeePlan", default: null },
  // YYYY-MM للاستحقاقات الدورية، أو manual:<random> للرسوم اليدوية
  periodKey: { type: String, required: true, maxlength: 60 },
  description: { type: String, required: true, trim: true, maxlength: 200 },
  dueDay: { ...DAY, required: true },
  grossMinor: { type: Number, required: true, min: 0 },
  discounts: [{ _id: false, kind: String, label: String, bp: Number, amountMinor: Number }],
  netMinor: { type: Number, required: true, min: 0 },
  // نطاق التقارير وقت الإنشاء (الحلقة/البرنامج)
  halaqa: { type: ObjectId, ref: "Halaqa", default: null },
  program: { type: ObjectId, ref: "Program", default: null },
  createdBy: { type: ObjectId, ref: "User" },
  ...voidFields,
}, { timestamps: true });
// استحقاق واحد فعال لكل اشتراك في كل فترة (توليد آمن عند التكرار)
chargeSchema.index({ subscription: 1, periodKey: 1 }, { unique: true, partialFilterExpression: { status: "active", subscription: { $type: "objectId" } } });
chargeSchema.index({ student: 1, dueDay: 1 });
chargeSchema.index({ dueDay: 1, status: 1 });

const expenseSchema = new mongoose.Schema({
  day: { ...DAY, required: true },
  category: { type: String, required: true, trim: true, maxlength: 80 },
  amountMinor: { type: Number, required: true, min: 1 },
  description: { type: String, trim: true, maxlength: 300 },
  method: { type: String, trim: true, maxlength: 60 },
  paidTo: { type: String, trim: true, maxlength: 120 },
  idempotencyKey: { type: String, trim: true, maxlength: 80 },
  replaces: { type: ObjectId, ref: "Expense" },
  createdBy: { type: ObjectId, ref: "User" },
  ...voidFields,
}, { timestamps: true });
expenseSchema.index({ idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } });
expenseSchema.index({ day: 1, status: 1 });

// قاعدة مستحقات معلم/مشرف — تحددها الإدارة (لا قواعد افتراضية)
const staffRuleSchema = new mongoose.Schema({
  user: { type: ObjectId, ref: "User", required: true },
  basis: { type: String, enum: ["fixed_monthly", "per_session", "per_hour", "per_student", "manual"], required: true },
  rateMinor: { type: Number, required: true, min: 0 },
  effectiveFrom: { ...DAY, required: true },
  active: { type: Boolean, default: true },
  notes: { type: String, trim: true, maxlength: 300 },
  createdBy: { type: ObjectId, ref: "User" },
}, { timestamps: true });
staffRuleSchema.index({ user: 1, effectiveFrom: -1 });

// مستحقات شهرية لمعلم/مشرف: تُحسب كمسودة ثم تُعتمد ثم تُصرف
const staffPayoutSchema = new mongoose.Schema({
  user: { type: ObjectId, ref: "User", required: true },
  periodKey: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
  rule: { type: ObjectId, ref: "StaffRule" },
  basis: String,
  units: { type: Number, min: 0 },
  rateMinor: { type: Number, min: 0 },
  baseMinor: { type: Number, min: 0, required: true },
  adjustments: [{ _id: false, label: { type: String, trim: true, maxlength: 120 }, amountMinor: Number }],
  netMinor: { type: Number, required: true, min: 0 },
  state: { type: String, enum: ["draft", "approved", "partial", "paid"], default: "draft" },
  paidMinor: { type: Number, min: 0, default: 0 },
  approvedBy: { type: ObjectId, ref: "User" },
  paidDay: DAY,
  method: { type: String, trim: true, maxlength: 60 },
  createdBy: { type: ObjectId, ref: "User" },
  ...voidFields,
}, { timestamps: true });
staffPayoutSchema.index({ user: 1, periodKey: 1 }, { unique: true, partialFilterExpression: { status: "active" } });

// دفعة فعلية من مستحق طاقم. فصل الدفعات يسمح بالصرف الجزئي والعكس من دون تعديل التاريخ المالي.
const staffPayoutPaymentSchema = new mongoose.Schema({
  payout: { type: ObjectId, ref: "StaffPayout", required: true },
  user: { type: ObjectId, ref: "User", required: true },
  amountMinor: { type: Number, required: true, min: 1 },
  day: { ...DAY, required: true },
  method: { type: String, required: true, trim: true, maxlength: 60 },
  treasury: { type: String, trim: true, maxlength: 80 },
  idempotencyKey: { type: String, required: true, trim: true, maxlength: 80 },
  createdBy: { type: ObjectId, ref: "User", required: true },
  ...voidFields,
}, { timestamps: true });
staffPayoutPaymentSchema.index({ idempotencyKey: 1 }, { unique: true });
staffPayoutPaymentSchema.index({ payout: 1, status: 1, day: 1 });

// حركات الخزينة اليدوية: رصيد افتتاحي، إيداع/سحب، تسوية. موجبة = داخلة، سالبة = خارجة.
const treasuryEntrySchema = new mongoose.Schema({
  day: { ...DAY, required: true },
  kind: { type: String, enum: ["opening", "deposit", "withdrawal", "adjustment"], required: true },
  amountMinor: { type: Number, required: true },
  note: { type: String, trim: true, maxlength: 300 },
  createdBy: { type: ObjectId, ref: "User" },
  ...voidFields,
}, { timestamps: true });
treasuryEntrySchema.index({ day: 1, status: 1 });

module.exports = {
  FeePlan: mongoose.model("FeePlan", feePlanSchema),
  Charge: mongoose.model("Charge", chargeSchema),
  Expense: mongoose.model("Expense", expenseSchema),
  StaffRule: mongoose.model("StaffRule", staffRuleSchema),
  StaffPayout: mongoose.model("StaffPayout", staffPayoutSchema),
  StaffPayoutPayment: mongoose.model("StaffPayoutPayment", staffPayoutPaymentSchema),
  TreasuryEntry: mongoose.model("TreasuryEntry", treasuryEntrySchema),
};
