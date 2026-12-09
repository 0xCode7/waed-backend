const mongoose = require("mongoose");

// رسائل الطلب — غير قابلة للتعديل أو الحذف (لا يوجد API لذلك).
// internal = ملاحظة داخلية للموظفين فقط، لا تُرسل لولي الأمر أبدًا.
const requestMessageSchema = new mongoose.Schema({
  request: { type: mongoose.Schema.Types.ObjectId, ref: "ParentRequest", required: true },
  author: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  authorName: { type: String, trim: true },
  authorRole: { type: String, trim: true },
  body: { type: String, required: true, trim: true, maxlength: 2000 },
  internal: { type: Boolean, default: false },
}, { timestamps: { createdAt: true, updatedAt: false } });

requestMessageSchema.index({ request: 1, _id: -1 });

module.exports = mongoose.model("RequestMessage", requestMessageSchema);
