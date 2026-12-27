const mongoose = require("mongoose");

// جهاز عليه تطبيق واعد: رمز طويل المدة لقراءة عناوين الإشعارات الجديدة فقط (utils/deviceInbox).
// نحفظ بصمة الرمز لا الرمز نفسه، ويُحذف تلقائيًا لو توقف التطبيق عن استخدامه.
const deviceTokenSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  tokenHash: { type: String, required: true, unique: true },
  tokenVersion: { type: Number, default: 0 },
  // نص الرسالة على شاشة القفل (مغلق افتراضيًا)
  preview: { type: Boolean, default: false },
  // عنوان الجهاز في Firebase (أندرويد فقط)، لإيقاظ التطبيق عند إشعار جديد
  pushToken: { type: String, default: undefined },
  lastSeenAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 90 },
}, { timestamps: { createdAt: true, updatedAt: false } });

module.exports = mongoose.model("DeviceToken", deviceTokenSchema);
