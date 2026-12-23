const mongoose = require("mongoose");

// التقرير الدوري للطالب (Phase 07): لقطة مقاييس محسوبة من البيانات المسجلة فقط لفترة محددة + مقارنة بالفترة السابقة.
// المسودة للطاقم فقط؛ ولي الأمر والطالب يريان المنشور (PRD FR-21). لا يُحذف — إعادة التوليد تحدّث اللقطة.
const periodReportSchema = new mongoose.Schema({
  student: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true },
  halaqa: { type: mongoose.Schema.Types.ObjectId, ref: "Halaqa", default: null },
  kind: { type: String, enum: ["weekly", "monthly", "custom"], default: "custom" },
  from: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  to: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  metrics: { type: mongoose.Schema.Types.Mixed, required: true },
  previous: { type: mongoose.Schema.Types.Mixed, default: null },
  status: { type: String, enum: ["draft", "published"], default: "draft" },
  teacherComment: { type: String, trim: true, maxlength: 1000 },
  source: { type: String, enum: ["manual", "automation"], default: "manual" },
  generatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  generatedAt: { type: Date, default: Date.now },
  publishedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  publishedAt: Date,
}, { timestamps: true });

periodReportSchema.index({ student: 1, from: 1, to: 1 }, { unique: true });
periodReportSchema.index({ halaqa: 1, from: -1 });
periodReportSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model("PeriodReport", periodReportSchema);
