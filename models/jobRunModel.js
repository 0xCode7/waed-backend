const mongoose = require("mongoose");

// سجل تشغيل المهام المجدولة (نجاح/فشل/تخطي) — للمراجعة وإعادة المحاولة
const jobRunSchema = new mongoose.Schema({
  name: { type: String, required: true },
  day: { type: String, default: null }, // يوم المركز للمهام اليومية
  status: { type: String, enum: ["ok", "failed", "skipped"], required: true },
  attempt: { type: Number, default: 1 },
  startedAt: { type: Date, required: true },
  finishedAt: { type: Date },
  summary: { type: mongoose.Schema.Types.Mixed },
  error: { type: String, maxlength: 500 },
}, { timestamps: false });

jobRunSchema.index({ name: 1, day: 1, status: 1 });
jobRunSchema.index({ startedAt: -1 });
// الاحتفاظ بالسجل 90 يومًا
jobRunSchema.index({ startedAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

module.exports = mongoose.model("JobRun", jobRunSchema);
