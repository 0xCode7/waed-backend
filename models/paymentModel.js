const mongoose = require("mongoose");

const paymentSchema = new mongoose.Schema({
  subscription: { type: mongoose.Schema.Types.ObjectId, ref: "Subscription", default: null },
  student: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true },
  amount: { type: Number, required: [true, "المبلغ مطلوب"], min: 0 },
  date: { type: Date, default: Date.now },
  method: { type: String, trim: true, default: "نقدًا في المركز" },
  monthsCovered: { type: Number, min: 0, max: 12, default: 1 },
  notes: { type: String, trim: true },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  // ===== الدفتر المالي =====
  // المبلغ بالقروش (مصدر الحساب). الدفعات القديمة بدونه تُحسب من amount (جنيه).
  amountMinor: { type: Number, min: 0 },
  day: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  receiptNo: { type: Number },
  // مفتاح منع التكرار عند إعادة إرسال نفس الطلب
  idempotencyKey: { type: String, trim: true, maxlength: 80 },
  // لا حذف نهائي: الإلغاء يُبقي السجل مع السبب. السجلات القديمة بدون الحقل = فعالة.
  status: { type: String, enum: ["active", "voided"], default: "active" },
  voidedAt: { type: Date },
  voidedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  voidReason: { type: String, trim: true, maxlength: 300 },
  // تصحيح: الدفعة الجديدة تشير للملغاة
  replaces: { type: mongoose.Schema.Types.ObjectId, ref: "Payment" },
}, { timestamps: true });

paymentSchema.index({ student: 1, date: -1 });
paymentSchema.index({ idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } });
paymentSchema.index({ receiptNo: 1 }, { unique: true, partialFilterExpression: { receiptNo: { $type: "number" } } });
paymentSchema.index({ day: 1 });

module.exports = mongoose.model("Payment", paymentSchema);
