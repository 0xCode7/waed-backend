const mongoose = require("mongoose");

// اشتراك Web Push لجهاز/متصفح مرتبط بحساب. يُحذف عند تسجيل الخروج أو عندما ترفضه خدمة الإشعارات (404/410).
const pushSubscriptionSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  endpoint: { type: String, required: true, unique: true, maxlength: 1000 },
  keys: {
    p256dh: { type: String, required: true, maxlength: 200 },
    auth: { type: String, required: true, maxlength: 100 },
  },
  userAgent: { type: String, maxlength: 200 },
  lastSuccessAt: { type: Date, default: null },
  failures: { type: Number, default: 0 },
  // معاينة محتوى الرسائل على شاشة القفل لهذا الجهاز (مغلقة افتراضيًا)
  preview: { type: Boolean, default: false },
}, { timestamps: true });

pushSubscriptionSchema.index({ user: 1 });

module.exports = mongoose.model("PushSubscription", pushSubscriptionSchema);
