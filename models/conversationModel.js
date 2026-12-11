const mongoose = require("mongoose");

// محادثة: خاصة بين شخصين (direct) أو غرفة جماعية.
// halaqa: غرفة حلقة (واحدة لكل حلقة). admin_teachers/admin_supervisors: غرف الإدارة مع المعلمين/المشرفين.
const CONVERSATION_TYPES = ["direct", "halaqa", "admin_teachers", "admin_supervisors", "custom"];
const CONVERSATION_STATUSES = ["active", "paused", "closed", "archived"];

const conversationSchema = new mongoose.Schema({
  type: { type: String, enum: CONVERSATION_TYPES, required: true },
  title: { type: String, trim: true, maxlength: 100 },
  halaqa: { type: mongoose.Schema.Types.ObjectId, ref: "Halaqa", default: null },
  // غرفة مجموعة برنامج متخصص (المجموعة نفسها مستند Halaqa يحمل program)
  program: { type: mongoose.Schema.Types.ObjectId, ref: "Program", default: null },
  // معرّفا الطرفين مرتبين (للمحادثة الخاصة فقط) — يمنع تكرار نفس المحادثة
  directKey: { type: String, default: null },
  // الغرفة الافتراضية "كل المعلمين"/"كل المشرفين": العضوية تُزامن تلقائيًا
  autoMembers: { type: Boolean, default: false },
  status: { type: String, enum: CONVERSATION_STATUSES, default: "active" },
  // سبب الإغلاق/الإيقاف: halaqa_inactive يُعاد فتحه تلقائيًا عند إعادة تفعيل الحلقة
  statusReason: { type: String, trim: true, maxlength: 40, default: null },
  lastMessage: {
    text: { type: String, maxlength: 200 },
    kind: { type: String },
    senderName: { type: String },
    at: { type: Date },
  },
  lastMessageAt: { type: Date, default: null },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
}, { timestamps: true });

conversationSchema.index({ halaqa: 1 }, { unique: true, partialFilterExpression: { type: "halaqa" } });
conversationSchema.index({ directKey: 1 }, { unique: true, partialFilterExpression: { type: "direct" } });
// غرفة افتراضية واحدة فقط لكل نوع ("كل المعلمين" / "كل المشرفين")
conversationSchema.index({ type: 1 }, { unique: true, partialFilterExpression: { autoMembers: true } });
conversationSchema.index({ lastMessageAt: -1 });

module.exports = mongoose.model("Conversation", conversationSchema);
module.exports.CONVERSATION_TYPES = CONVERSATION_TYPES;
module.exports.CONVERSATION_STATUSES = CONVERSATION_STATUSES;
