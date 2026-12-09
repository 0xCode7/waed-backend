const mongoose = require("mongoose");

// رسالة. الحذف ناعم: deletedAt + إخفاء المحتوى في كل الردود (السجل يبقى).
const messageSchema = new mongoose.Schema({
  conversation: { type: mongoose.Schema.Types.ObjectId, ref: "Conversation", required: true },
  sender: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  senderName: { type: String, trim: true },
  senderRole: { type: String, trim: true },
  kind: { type: String, enum: ["text", "attachment"], default: "text" },
  text: { type: String, trim: true, maxlength: 4000 },
  attachment: { type: mongoose.Schema.Types.ObjectId, ref: "Attachment", default: null },
  replyTo: { type: mongoose.Schema.Types.ObjectId, ref: "Message", default: null },
  // يمنع تكرار نفس الرسالة عند إعادة الإرسال بعد انقطاع الشبكة
  clientKey: { type: String, default: undefined },
  deletedAt: { type: Date, default: null },
  deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
}, { timestamps: { createdAt: true, updatedAt: false } });

messageSchema.index({ conversation: 1, createdAt: -1, _id: -1 });
messageSchema.index({ sender: 1, clientKey: 1 }, { unique: true, partialFilterExpression: { clientKey: { $type: "string" } } });

module.exports = mongoose.model("Message", messageSchema);
