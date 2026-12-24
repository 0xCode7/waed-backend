const mongoose = require("mongoose");

// سجل كارت الطالب: المشاكل والشكاوى من أول التحاقه. للطاقم فقط (المعلم والإدارة والمشرف) — لا يصل لولي الأمر أبدًا.
const INCIDENT_KINDS = ["behavior", "parent_complaint", "center_complaint", "other"];
const INCIDENT_SOURCES = ["manual", "daily_evaluation", "import"];

const studentIncidentSchema = new mongoose.Schema({
  student: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true },
  halaqa: { type: mongoose.Schema.Types.ObjectId, ref: "Halaqa", default: null },
  kind: { type: String, enum: INCIDENT_KINDS, required: true },
  day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  description: { type: String, trim: true, required: true, maxlength: 1000 },
  action: { type: String, trim: true, maxlength: 500 },
  source: { type: String, enum: INCIDENT_SOURCES, default: "manual" },
  // للمصدر daily_evaluation: سجل المتابعة المرتبط (تحديث/حذف تلقائي مع ملاحظة السلوك)
  followUp: { type: mongoose.Schema.Types.ObjectId, ref: "StudentFollowUp", default: null },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  createdByName: { type: String, trim: true },
}, { timestamps: true });

studentIncidentSchema.index({ student: 1, day: -1 });
studentIncidentSchema.index({ followUp: 1 }, { unique: true, partialFilterExpression: { followUp: { $type: "objectId" } } });

module.exports = mongoose.model("StudentIncident", studentIncidentSchema);
module.exports.INCIDENT_KINDS = INCIDENT_KINDS;
module.exports.INCIDENT_SOURCES = INCIDENT_SOURCES;
