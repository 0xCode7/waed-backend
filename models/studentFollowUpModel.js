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
  // لحظة وصول الطالب: يضبطها الخادم عند تسجيل الحضور في جلسة اليوم المفتوحة، ويمكن للمعلم تعديلها (أساس درجة التبكير).
  arrivedAt: { type: Date },
  // آخر تعديل يدوي لوقت الوصول (للمراجعة)
  arrivalEdited: {
    type: { _id: false, at: Date, by: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, from: Date },
    default: undefined,
  },
  // مصدر قرار الحضور (Phase 08): manual يدوي، live_review اعتمده المعلم بعد مراجعة حضور الجلسة المباشرة. الحضور لا يُكتب تلقائيًا أبدًا.
  attendanceSource: { type: String, enum: ['manual', 'live_review'] },
  // سجل مراجعات التعديل بعد إنهاء الجلسة (Phase 07): لقطة ما قبل التعديل، آخر 20 فقط — يراها الطاقم فقط
  revisions: {
    type: [{
      _id: false,
      at: { type: Date, default: Date.now },
      by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      byName: String,
      before: { type: mongoose.Schema.Types.Mixed },
    }],
    default: undefined,
  },
  // ===== Phase 01 (منظم) =====
  // الحفظ الجديد الذي سمّعه الطالب في الجلسة
  memorization: { type: gradedPortionSchema, default: undefined },
  // المراجعة القريبة التي سمّعها الطالب (الحقل الأصلي review للتوافق)
  review: { type: gradedPortionSchema, default: undefined },
  // المراجعة البعيدة (اختيارية)
  farReview: { type: gradedPortionSchema, default: undefined },
  // أخطاء مرتبطة بآية محددة (حفظ/تجويد) — يُسجلها المعلم من المصحف أثناء التسميع (اختيارية)
  mistakeLog: {
    type: [{
      _id: false,
      kind: { type: String, enum: ["hifz", "tajweed"], required: true },
      part: { type: String, enum: ["memorization", "review", "farReview"], default: "memorization" },
      surah: { type: Number, min: 1, max: 114, required: true },
      ayah: { type: Number, min: 1, max: 286, required: true },
      note: { type: String, trim: true, maxlength: 120 },
    }],
    default: undefined,
  },
  // التقييم العام (الالتزام والأداء في الجلسة)
  overallGrade: { type: String, enum: GRADES },
  // تقييم اليوم من 50 (تقييم فرسان الحلقات): بنود يقيّمها المعلم. الحفظ والتبكير والفجر تُحسب على الخادم (utils/dailyEvaluation.js)
  evaluation: {
    type: {
      _id: false,
      behavior: { type: Number, min: 0, max: 5 },
      behaviorNote: { type: String, trim: true, maxlength: 300 },
      attention: { type: Number, min: 0, max: 5 },
      listening: { type: Number, min: 0, max: 5 },
      bag: { type: Number, enum: [0, 5] },
    },
    default: undefined,
  },
  // قرار المعلم: إرسال ملاحظة السلوك / التقييم الكامل من 50 لولي الأمر (بشكل خاص، لا للغرفة)
  shareBehavior: { type: Boolean, default: undefined },
  shareReport: { type: Boolean, default: undefined },
  // لقطة ما شاركه المعلم فعلًا مع ولي الأمر (تُحدَّث عند الإنهاء أو تعديل جلسة مكتملة) — الحقل الوحيد من التقييم الذي يصل لولي الأمر
  sharedWithParent: { type: mongoose.Schema.Types.Mixed, default: undefined },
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
