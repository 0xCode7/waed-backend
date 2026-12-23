const mongoose = require("mongoose");

// إشعارات داخل المنصة. key يمنع تكرار إشعار لنفس الحدث لنفس المستخدم.
const NOTIFICATION_TYPES = [
  "followup", "absence", "homework", "homework_due",
  "request_new", "request_reply", "request_parent_reply", "request_status",
  "announcement", "account", "program", "message",
  "join_request", "award", "initiative", "finance",
  // Phase 07a
  "listening", "supervision", "training",
  // Phase 07
  "report_review", "period_report", "automation",
  // Phase 08
  "live",
];

const notificationSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  type: { type: String, enum: NOTIFICATION_TYPES, required: true },
  key: { type: String, required: true, maxlength: 200 },
  title: { type: String, required: true, trim: true, maxlength: 140 },
  body: { type: String, trim: true, maxlength: 400 },
  // مسار داخلي في الواجهة فقط (/dashboard/...)
  link: { type: String, trim: true, maxlength: 200 },
  readAt: { type: Date, default: null },
}, { timestamps: { createdAt: true, updatedAt: false } });

notificationSchema.index({ user: 1, key: 1 }, { unique: true });
notificationSchema.index({ user: 1, createdAt: -1 });
notificationSchema.index({ user: 1, readAt: 1 });

module.exports = mongoose.model("Notification", notificationSchema);
module.exports.NOTIFICATION_TYPES = NOTIFICATION_TYPES;
