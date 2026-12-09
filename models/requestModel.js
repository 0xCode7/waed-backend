const mongoose = require("mongoose");

// طلبات أولياء الأمور (استفسار/شكوى/مقترح...) — لا يوجد API لحذفها، والتاريخ يُحفظ كاملًا
const REQUEST_TYPES = ["inquiry", "complaint", "suggestion", "contact", "student_issue", "admin_other"];
const REQUEST_STATUSES = ["new", "in_review", "awaiting_parent", "answered", "resolved", "closed"];
// الطلبات التعليمية: يراها مشرف حلقة الطالب (باقي الأنواع للإدارة فقط)
const EDUCATIONAL_TYPES = ["student_issue"];

const requestSchema = new mongoose.Schema({
  number: { type: Number, required: true, unique: true },
  parent: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: "Student", default: null },
  type: { type: String, enum: REQUEST_TYPES, required: true },
  subject: { type: String, required: true, trim: true, maxlength: 120 },
  status: { type: String, enum: REQUEST_STATUSES, default: "new" },
  assignee: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  // مفتاح من الواجهة يمنع إنشاء نفس الطلب مرتين (ضغط مزدوج / إعادة إرسال)
  clientKey: { type: String, trim: true, maxlength: 64 },
  lastMessageAt: { type: Date },
  lastMessageBy: { type: String, enum: ["parent", "staff"] },
  // آخر رد ظاهر من المركز (للعرض في قائمة ولي الأمر — لا يشمل الملاحظات الداخلية)
  lastReplyAt: { type: Date, default: null },
  lastReplyPreview: { type: String, trim: true, maxlength: 160 },
  // منذ متى ينتظر ولي الأمر ردًا (null = لا ينتظر)
  waitingSince: { type: Date, default: null },
  closedAt: { type: Date, default: null },
  reopenCount: { type: Number, default: 0 },
  history: [{
    _id: false,
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    byName: String,
    byRole: String,
    action: { type: String, enum: ["created", "status", "assign", "close", "reopen", "reply", "parent_reply"] },
    from: String,
    to: String,
  }],
}, { timestamps: true });

requestSchema.index({ parent: 1, updatedAt: -1 });
requestSchema.index({ status: 1, updatedAt: -1 });
requestSchema.index({ waitingSince: 1 });
requestSchema.index({ student: 1 });
requestSchema.index({ assignee: 1, status: 1 });
requestSchema.index({ parent: 1, clientKey: 1 }, { unique: true, partialFilterExpression: { clientKey: { $type: "string" } } });

module.exports = mongoose.model("ParentRequest", requestSchema);
module.exports.REQUEST_TYPES = REQUEST_TYPES;
module.exports.REQUEST_STATUSES = REQUEST_STATUSES;
module.exports.EDUCATIONAL_TYPES = EDUCATIONAL_TYPES;
