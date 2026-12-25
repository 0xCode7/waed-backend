const mongoose = require("mongoose");

// خطة الطالب: هدف الحفظ، ودورة المراجعة، واختبارات الأجزاء (سجل واحد لكل طالب)
const juzTestSchema = new mongoose.Schema({
  juz: { type: Number, required: true, min: 1, max: 30 },
  day: { type: String, required: true },
  grade: { type: Number, min: 0, max: 100, default: null },
  result: { type: String, enum: ["pass", "retake"], required: true },
  notes: { type: String, trim: true, maxlength: 300 },
  examiner: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  examinerName: String,
}, { timestamps: { createdAt: true, updatedAt: false } });

const studentPlanSchema = new mongoose.Schema({
  student: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true, unique: true },
  // كمية الحفظ الجديد في كل جلسة (بالآيات)
  sessionAyahs: { type: Number, min: 1, max: 200, default: null },
  // الهدف: عدد الأجزاء الكلي اللي عايز يوصله، وتاريخ مستهدف اختياري
  goalJuz: { type: Number, min: 1, max: 30, default: null },
  targetDay: { type: String, default: null },
  // المراجعة: المحفوظ كله بيتقسم على عدد الأيام ده
  reviewCycleDays: { type: Number, min: 3, max: 60, default: 14 },
  notes: { type: String, trim: true, maxlength: 500 },
  juzTests: [juzTestSchema],
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
}, { timestamps: true });

module.exports = mongoose.model("StudentPlan", studentPlanSchema);
