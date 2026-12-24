const mongoose = require("mongoose");
const { portionSchema } = require("./portionSchema");

// review = المراجعة الصغرى، far_review = المراجعة الكبرى (زي شيت «المطلوب حفظه»)
const HOMEWORK_TYPES = ["memorization", "review", "far_review", "other"];
const HOMEWORK_STATUSES = ["pending", "done", "partial", "not_done"];

// الواجب القادم للطالب: يُسند في جلسة ويُتابع إنجازه في جلسة لاحقة
const homeworkSchema = new mongoose.Schema({
  student: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true },
  halaqa: { type: mongoose.Schema.Types.ObjectId, ref: "Halaqa", required: true },
  // الجلسة التي أُسند فيها (يظهر لولي الأمر بعد إنهائها)
  session: { type: mongoose.Schema.Types.ObjectId, ref: "HalaqaReport", required: true },
  assignedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  type: { type: String, enum: HOMEWORK_TYPES, default: "memorization" },
  portion: { type: portionSchema, default: undefined },
  description: { type: String, trim: true, maxlength: 300 },
  dueDay: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  status: { type: String, enum: HOMEWORK_STATUSES, default: "pending" },
  checkedAt: { type: Date },
  checkedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  checkedSession: { type: mongoose.Schema.Types.ObjectId, ref: "HalaqaReport" },
  // ملاحظة داخلية على الواجب — لا تظهر لولي الأمر
  teacherNote: { type: String, trim: true, maxlength: 500 },
  // إبلاغ الطالب/ولي الأمر بأنه أنهى الواجب (لا يغيّر status الذي يسجله المعلم)
  selfDoneAt: { type: Date, default: null },
  selfDoneBy: { type: String, enum: ["student", "parent", null], default: null },
}, { timestamps: true });

// واجب واحد من كل نوع للطالب في كل جلسة (الحفظ مرة والمراجعة مرة)
homeworkSchema.index({ session: 1, student: 1, type: 1 }, { unique: true });
homeworkSchema.index({ student: 1, status: 1, dueDay: 1 });
homeworkSchema.index({ halaqa: 1, dueDay: 1 });

module.exports = mongoose.model("Homework", homeworkSchema);
module.exports.HOMEWORK_TYPES = HOMEWORK_TYPES;
module.exports.HOMEWORK_STATUSES = HOMEWORK_STATUSES;
