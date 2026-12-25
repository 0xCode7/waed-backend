const mongoose = require("mongoose");

// طلب انضمام من الموقع العام. لا يُنشئ أي حساب — الإدارة تتابعه وتتواصل مع ولي الأمر.
const JOIN_STATUSES = ["new", "contacted", "under_review", "accepted", "rejected", "archived"];
const OPEN_STATUSES = ["new", "contacted", "under_review"];

const joinRequestSchema = new mongoose.Schema({
  number: { type: Number, required: true, unique: true },
  guardianName: { type: String, required: true, trim: true, maxlength: 80 },
  phone: { type: String, required: true, trim: true },
  studentName: { type: String, required: true, trim: true, maxlength: 80 },
  studentAge: { type: Number, min: 3, max: 80 },
  gender: { type: String, enum: ["male", "female"] },
  program: { type: mongoose.Schema.Types.ObjectId, ref: "Program", default: null },
  registrationType: { type: String, enum: ["regular", "program"], required: true, default: "regular" },
  deliveryPreference: { type: String, enum: ["in_person", "online", "any"], default: "any" },
  // لمن الطلب: ابن/ابنة أو مقدم الطلب نفسه (الكبار)
  applicant: { type: String, enum: ["child", "self"], default: "child" },
  preferredTime: { type: String, enum: ["morning", "afternoon", "evening", "any"], default: "any" },
  memorized: { type: String, trim: true, maxlength: 80 },
  notes: { type: String, trim: true, maxlength: 500 },
  status: { type: String, enum: JOIN_STATUSES, default: "new" },
  // قفل التكرار: true لأول طلب مفتوح لهذا الرقم فقط. طلبات الإخوة بنفس الرقم sibling وتُعرف حالتها من status
  sibling: { type: Boolean, default: false },
  open: { type: Boolean, default: true },
  internalNote: { type: String, trim: true, maxlength: 1000 },
  enrollmentResult: {
    student: { type: mongoose.Schema.Types.ObjectId, ref: "Student" },
    parent: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    halaqa: { type: mongoose.Schema.Types.ObjectId, ref: "Halaqa" },
    enrollment: { type: mongoose.Schema.Types.ObjectId, ref: "Enrollment" },
    joinedAt: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
    completedAt: Date,
    completedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  history: [{
    _id: false,
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    byName: String,
    from: String,
    to: String,
    note: String,
  }],
}, { timestamps: true });

joinRequestSchema.pre("validate", function setOpen() {
  this.open = OPEN_STATUSES.includes(this.status) && !this.sibling;
});

joinRequestSchema.index({ phone: 1 }, { unique: true, partialFilterExpression: { open: true } });
joinRequestSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model("JoinRequest", joinRequestSchema);
module.exports.JOIN_STATUSES = JOIN_STATUSES;
module.exports.OPEN_STATUSES = OPEN_STATUSES;
