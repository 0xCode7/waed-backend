const mongoose = require("mongoose");

// تسجيل طالب في برنامج. المجموعة (group) حلقة مرتبطة بالبرنامج.
// السجلات التعليمية مرتبطة بالجلسات، فالنقل بين المجموعات لا يحذف أي تاريخ.
const ENROLLMENT_STATUSES = ["requested", "under_review", "awaiting_group", "enrolled", "suspended", "completed", "withdrawn", "rejected"];
// الحالات المنتهية: تسمح بتسجيل جديد لنفس الطالب في نفس البرنامج
const CLOSED_STATUSES = ["completed", "withdrawn", "rejected"];

const enrollmentSchema = new mongoose.Schema({
  student: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true },
  program: { type: mongoose.Schema.Types.ObjectId, ref: "Program", required: true },
  group: { type: mongoose.Schema.Types.ObjectId, ref: "Halaqa", default: null },
  status: { type: String, enum: ENROLLMENT_STATUSES, required: true },
  // true طالما التسجيل غير منتهٍ — عليه index فريد يمنع التسجيل المكرر
  open: { type: Boolean, default: true },
  joinedAt: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  source: { type: String, enum: ["admin", "parent"], default: "admin" },
  requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  // رسالة ولي الأمر عند الطلب، ورسالة الإدارة الظاهرة له (طلب معلومات / سبب الرفض)
  parentNote: { type: String, trim: true, maxlength: 500 },
  adminMessage: { type: String, trim: true, maxlength: 500 },
  history: [{
    _id: false,
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    byName: String,
    action: String,
    from: String,
    to: String,
    fromGroup: { type: mongoose.Schema.Types.ObjectId, ref: "Halaqa" },
    toGroup: { type: mongoose.Schema.Types.ObjectId, ref: "Halaqa" },
    note: String,
  }],
}, { timestamps: true });

enrollmentSchema.pre("validate", function setOpen() {
  this.open = !CLOSED_STATUSES.includes(this.status);
});

enrollmentSchema.index({ student: 1, program: 1 }, { unique: true, partialFilterExpression: { open: true } });
enrollmentSchema.index({ program: 1, status: 1 });
enrollmentSchema.index({ group: 1, status: 1 });

module.exports = mongoose.model("Enrollment", enrollmentSchema);
module.exports.ENROLLMENT_STATUSES = ENROLLMENT_STATUSES;
module.exports.CLOSED_STATUSES = CLOSED_STATUSES;
