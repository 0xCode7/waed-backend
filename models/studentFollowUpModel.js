const mongoose = require("mongoose");
const { GRADES, gradedPortionSchema } = require("./portionSchema");

// متابعة طالب في جلسة: الحضور + الحفظ الجديد + المراجعة + التقييم العام + الملاحظات
const studentFollowUpSchema = new mongoose.Schema({
  report: { type: mongoose.Schema.Types.ObjectId, ref: "HalaqaReport", required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true },
  attendance: {
    type: String,
    enum: ["present", "absent", "excused", "late"],
    required: true,
  },
  // ===== Phase 01 (منظم) =====
  // الحفظ الجديد الذي سمّعه الطالب في الجلسة
  memorization: { type: gradedPortionSchema, default: undefined },
  // المراجعة التي سمّعها الطالب
  review: { type: gradedPortionSchema, default: undefined },
  // التقييم العام (الالتزام والأداء في الجلسة)
  overallGrade: { type: String, enum: GRADES },
  // ملاحظة موجهة لولي الأمر — تظهر له بعد إنهاء الجلسة
  parentNote: { type: String, trim: true, maxlength: 500 },
  // ملاحظة داخلية للمعلم والإدارة والمشرف — لا تظهر لولي الأمر أبدًا
  teacherNotes: { type: String, trim: true, maxlength: 1000 },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  // ===== حقول نصية قديمة (قبل Phase 01) — تبقى للسجلات التاريخية =====
  newMemorization: { type: String, trim: true },
  revision: { type: String, trim: true },
  // مقدار المراجعة بالأجزاء (اختياري) لحساب "المراجعة هذا الشهر"
  revisionJuz: { type: Number, min: 0, max: 30 },
  recitationRating: { type: String, trim: true },
  behaviorRating: { type: String, trim: true },
  homework: { type: String, trim: true },
}, { timestamps: true });

studentFollowUpSchema.index({ report: 1, student: 1 }, { unique: true });
studentFollowUpSchema.index({ student: 1 });

module.exports = mongoose.model("StudentFollowUp", studentFollowUpSchema);
module.exports.GRADES = GRADES;
