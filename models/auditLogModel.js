const mongoose = require("mongoose");

// سجل العمليات الإدارية — إضافة فقط (لا يوجد API لتعديله أو حذفه)
const auditLogSchema = new mongoose.Schema({
  actor: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  actorName: { type: String, trim: true },
  actorRole: { type: String, trim: true },
  action: { type: String, required: true, trim: true },
  entity: {
    type: { type: String, required: true, trim: true },
    id: { type: mongoose.Schema.Types.ObjectId },
    label: { type: String, trim: true },
  },
  summary: { type: String, trim: true, maxlength: 500 },
  // القيم السابقة والجديدة للحقول المهمة فقط (بدون أسرار)
  changes: [{
    _id: false,
    field: String,
    from: mongoose.Schema.Types.Mixed,
    to: mongoose.Schema.Types.Mixed,
    // أسماء مقروءة للحقول المرجعية (الحلقة / ولي الأمر / المعلم / المشرف) وقت العملية
    fromLabel: String,
    toLabel: String,
  }],
  meta: { type: mongoose.Schema.Types.Mixed },
}, { timestamps: { createdAt: true, updatedAt: false } });

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ "entity.type": 1, "entity.id": 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });

module.exports = mongoose.model("AuditLog", auditLogSchema);
