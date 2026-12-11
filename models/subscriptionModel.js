const mongoose = require("mongoose");

const subscriptionSchema = new mongoose.Schema({
  student: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true, unique: true },
  plan: { type: String, trim: true, default: "اشتراك شهري" },
  amount: { type: Number, required: [true, "قيمة الاشتراك مطلوبة"], min: 0 },
  discount: {
    label: { type: String, trim: true },
    percent: { type: Number, min: 0, max: 100, default: 0 },
  },
  startDate: { type: Date, required: true },
  renewalDate: { type: Date, required: true },
  // الحالة اليدوية من الإدارة. active = الحالة بتتحسب من موعد التجديد
  state: { type: String, enum: ["active", "suspended", "expired"], default: "active" },
  notes: { type: String, trim: true },
  // ===== الدفتر المالي (Next Generation) =====
  // القيمة بالقروش (مصدر الحساب). amount بالجنيه يبقى للتوافق مع الواجهات القديمة.
  amountMinor: { type: Number, min: 0 },
  // دورية الاستحقاق (تبدأ من شهر startDate)
  cycle: { type: String, enum: ["monthly", "quarterly", "yearly", "once"], default: "monthly" },
  feePlan: { type: mongoose.Schema.Types.ObjectId, ref: "FeePlan", default: null },
  // إعفاء كلي (100) أو جزئي بنسبة، مع سببه
  exemption: {
    percent: { type: Number, min: 0, max: 100, default: 0 },
    reason: { type: String, trim: true, maxlength: 200 },
  },
  // خصم ثابت بالقروش على كل استحقاق
  fixedDiscountMinor: { type: Number, min: 0, default: 0 },
}, { timestamps: true });

module.exports = mongoose.model("Subscription", subscriptionSchema);
