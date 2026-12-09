const mongoose = require("mongoose");

// الجلسة التعليمية للحلقة (اسم الـmodel قديم: HalaqaReport). جلسة واحدة لكل حلقة في اليوم.
const halaqaReportSchema = new mongoose.Schema({
  halaqa: { type: mongoose.Schema.Types.ObjectId, ref: "Halaqa", required: true },
  // من سجّل الجلسة (إسناد تاريخي؛ الصلاحيات تُحسب من معلم الحلقة الحالي)
  teacher: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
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
  completedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
}, { timestamps: true });

// يمنع تكرار جلسة نفس الحلقة في نفس اليوم (حتى مع طلبات متزامنة)
halaqaReportSchema.index(
  { halaqa: 1, day: 1 },
  { unique: true, partialFilterExpression: { day: { $type: "string" } } },
);
halaqaReportSchema.index({ halaqa: 1, date: -1 });

module.exports = mongoose.model("HalaqaReport", halaqaReportSchema);
