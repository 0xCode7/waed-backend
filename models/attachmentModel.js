const mongoose = require("mongoose");

// بيانات المرفق فقط — الملف نفسه على القرص خارج مجلد الكود (UPLOAD_DIR) باسم عشوائي بدون امتداد.
const ATTACHMENT_KINDS = ["image", "video", "audio", "voice", "pdf", "document"];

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
}, { timestamps: { createdAt: true, updatedAt: false } });

attachmentSchema.index({ conversation: 1, createdAt: -1 });
attachmentSchema.index({ storageKey: 1 }, { unique: true });

module.exports = mongoose.model("Attachment", attachmentSchema);
module.exports.ATTACHMENT_KINDS = ATTACHMENT_KINDS;
