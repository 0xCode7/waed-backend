const mongoose = require("mongoose");

// الجلسة التعليمية للحلقة (اسم الـmodel قديم: HalaqaReport). جلسة واحدة لكل حلقة في اليوم.
const halaqaReportSchema = new mongoose.Schema({
  halaqa: { type: mongoose.Schema.Types.ObjectId, ref: "Halaqa", required: true },
  // من سجّل الجلسة (إسناد تاريخي؛ الصلاحيات تُحسب من معلم الحلقة الحالي)
  teacher: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  // منشئ التقرير الفعلي. لا تُشتق الملكية من الدور أو من معلم الحلقة الحالي.
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, immutable: true },
  date: { type: Date, required: true },
  // يوم الجلسة بتوقيت المركز YYYY-MM-DD (الجلسات القديمة قبل Phase 01 بدونه)
  day: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  generalTopic: { type: String, trim: true, maxlength: 200 },
  // ملاحظة عامة داخلية للجلسة — لا تظهر لولي الأمر
  generalNotes: { type: String, trim: true, maxlength: 1000 },
  // open = جارية (لا يراها ولي الأمر) / completed = أنهاها المعلم وأصبحت متاحة لولي الأمر.
  // الجلسات القديمة (بدون الحقل) تُعامل كمكتملة.
  status: { type: String, enum: ["open", "completed"], default: "completed" },
  // رابط اجتماع لهذه الجلسة فقط (اختياري، يتجاوز رابط المجموعة)
  meetingLink: { type: String, trim: true, maxlength: 500 },
  completedAt: { type: Date },
  // تقرير غرفة الحلقة: pending = ينتظر مراجعة المشرف قبل النشر، published = نُشر في الغرفة
  roomReport: {
    status: { type: String, enum: ["pending", "published", null], default: null },
    requestedAt: Date,
    publishedAt: Date,
    publishedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  // فارس الحلقة: confirmed = المعلم اختار (students)، skipped = مفيش فارس النهارده
  knight: {
    status: { type: String, enum: ["confirmed", "skipped", null], default: null },
    students: [{ type: mongoose.Schema.Types.ObjectId, ref: "Student" }],
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    decidedAt: Date,
  },
  completedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  correctionStatus: { type: String, enum: ["none", "requested", "resolved"], default: "none" },
  attendanceCompletedAt: Date,
  attendanceMethod: { type: String, enum: ['individual_arrival','bulk','imported'], default: 'bulk' },
  reviewNotes: [{
    _id: false,
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    byName: { type: String, required: true },
    kind: { type: String, enum: ["administrative", "supervisory", "correction_request", "correction_response"], required: true },
    text: { type: String, required: true, trim: true, maxlength: 1000 },
  }],
}, { timestamps: true });

// يمنع تكرار جلسة نفس الحلقة في نفس اليوم (حتى مع طلبات متزامنة)
halaqaReportSchema.index(
  { halaqa: 1, day: 1 },
  { unique: true, partialFilterExpression: { day: { $type: "string" } } },
);
halaqaReportSchema.index({ halaqa: 1, date: -1 });

module.exports = mongoose.model("HalaqaReport", halaqaReportSchema);
