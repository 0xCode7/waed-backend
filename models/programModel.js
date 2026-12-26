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
  audiences: [{ type: String, enum: ['student','teacher','supervisor','parent','admin','all'] }],
  registrationMode: { type: String, enum: ['direct','request','assignment'], default: 'request' },
  pricing: { type: String, enum: ['free','paid'], default: 'free' },
  fee: { type: Number, min: 0, default: 0 },
  content: [{ title: { type: String, required: true }, kind: { type: String, enum: ['text','video','link','file','quran_session','assignment','quiz'] }, body: String, url: String, order: Number, required: Boolean }],
  // مشاركة الموظفين (معلم/مشرف) في البرامج التدريبية. الحقول بعد progress إضافية (Phase 06.3) ولها قيم افتراضية آمنة للسجلات القديمة.
  contextualMembers: [{
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, role: { type: String, enum: ['participant','trainer','supervisor'] }, required: { type: Boolean, default: false }, progress: { type: Number, min: 0, max: 100, default: 0 },
    status: { type: String, enum: ['enrolled','completed','withdrawn'], default: 'enrolled' }, enrolledAt: Date, completedAt: Date,
    outcome: { rating: { type: Number, min: 1, max: 5 }, notes: { type: String, trim: true, maxlength: 500 } },
  }],
  certificate: { enabled: { type: Boolean, default: false }, approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' } },
  goal: { type: String, trim: true, maxlength: 500 },
  // غلاف البرنامج في لوحة التحكم والموقع العام (اختياري)
  imageId: { type: mongoose.Schema.Types.ObjectId, ref: "SiteMedia", default: null },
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
programSchema.index({ imageId: 1 }, { partialFilterExpression: { imageId: { $type: "objectId" } } });
programSchema.index({ teachers: 1 });
programSchema.index({ supervisors: 1 });

module.exports = mongoose.model("Program", programSchema);
module.exports.PROGRAM_STATUSES = PROGRAM_STATUSES;
module.exports.DELIVERY_MODES = DELIVERY_MODES;
