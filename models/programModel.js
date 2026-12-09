const mongoose = require("mongoose");

const PROGRAM_STATUSES = ["draft", "open", "closed", "running", "completed", "paused"];
const DELIVERY_MODES = ["in_person", "online", "hybrid"];

// خطة تعليمية مرنة وبسيطة: أهداف + وحدات (موضوعات/أسابيع) + معايير إكمال
const unitSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true, maxlength: 120 },
  topics: [{ type: String, trim: true, maxlength: 120 }],
  // نص حر للمدة أو الأسبوع ("الأسبوع 1-2")
  period: { type: String, trim: true, maxlength: 60 },
  // إنجاز الوحدة (تسجله الإدارة أو معلم البرنامج) — أساس "تقدم الخطة"
  completedAt: { type: Date, default: null },
  completedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
}, { _id: true });

const programSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, trim: true, maxlength: 1000 },
  type: { type: mongoose.Schema.Types.ObjectId, ref: "ProgramType", required: true },
  audience: { type: String, trim: true, maxlength: 200 },
  goal: { type: String, trim: true, maxlength: 500 },
  deliveryMode: { type: String, enum: DELIVERY_MODES, default: "in_person" },
  startDate: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  endDate: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  status: { type: String, enum: PROGRAM_STATUSES, default: "draft" },
  teachers: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
  supervisors: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
  capacity: { type: Number, min: 1, max: 5000 },
  requirements: { type: String, trim: true, maxlength: 500 },
  // يظهر لأولياء الأمور ويقبل طلبات التسجيل عندما تكون الحالة "مفتوح للتسجيل"
  parentRegistration: { type: Boolean, default: false },
  plan: {
    objectives: [{ type: String, trim: true, maxlength: 200 }],
    units: [unitSchema],
    homework: { type: String, trim: true, maxlength: 500 },
    assessment: { type: String, trim: true, maxlength: 500 },
    completionCriteria: { type: String, trim: true, maxlength: 500 },
  },
}, { timestamps: true });

programSchema.index({ status: 1 });
programSchema.index({ teachers: 1 });
programSchema.index({ supervisors: 1 });

module.exports = mongoose.model("Program", programSchema);
module.exports.PROGRAM_STATUSES = PROGRAM_STATUSES;
module.exports.DELIVERY_MODES = DELIVERY_MODES;
