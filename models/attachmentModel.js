const mongoose = require("mongoose");

// بيانات المرفق فقط — الملف نفسه على القرص خارج مجلد الكود (UPLOAD_DIR) باسم عشوائي بدون امتداد.
const ATTACHMENT_KINDS = ["image", "video", "audio", "voice", "pdf", "document"];
const SCAN_STATUSES = ["pending", "clean", "infected", "failed"];

const attachmentSchema = new mongoose.Schema({
  conversation: { type: mongoose.Schema.Types.ObjectId, ref: "Conversation", required: true },
  uploader: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  kind: { type: String, enum: ATTACHMENT_KINDS, required: true },
  mime: { type: String, required: true },
  size: { type: Number, required: true },
  name: { type: String, trim: true, maxlength: 160 },
  storageKey: { type: String, required: true },
  duration: { type: Number, default: null },
  // يُربط بالرسالة عند الإرسال؛ المرفق غير المربوط لا يُعرض إلا لرافعه
  message: { type: mongoose.Schema.Types.ObjectId, ref: "Message", default: null },
  // فحص الفيروسات: لا وصول للملف إلا بعد clean. المرفقات الأقدم (بدون الحقل) تُعامل كـpending وتُفحص تلقائيًا.
  scanStatus: { type: String, enum: SCAN_STATUSES, default: "pending" },
  scanResult: { type: String, trim: true, maxlength: 200, default: null },
  scanEngine: { type: String, trim: true, maxlength: 80, default: null },
  scannedAt: { type: Date, default: null },
  scanAttempts: { type: Number, default: 0 },
  // الملف أُزيل من القرص (مصاب أو غير مرسل وانتهت مدته). السجل يبقى.
  purgedAt: { type: Date, default: null },
  purgeReason: { type: String, trim: true, maxlength: 40, default: null },
}, { timestamps: { createdAt: true, updatedAt: false } });

attachmentSchema.index({ conversation: 1, createdAt: -1 });
attachmentSchema.index({ storageKey: 1 }, { unique: true });
attachmentSchema.index({ scanStatus: 1, createdAt: 1 });
attachmentSchema.index({ message: 1, createdAt: 1 });

module.exports = mongoose.model("Attachment", attachmentSchema);
module.exports.ATTACHMENT_KINDS = ATTACHMENT_KINDS;
module.exports.SCAN_STATUSES = SCAN_STATUSES;
