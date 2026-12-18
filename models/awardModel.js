const mongoose = require("mongoose");

// التكريم: فارس الحلقة / فارس الشهر / تكريم مخصص. لا يُحذف أي سجل — الإلغاء حالة.
// النشر داخل المنصة فقط (ولي الأمر والطالب)؛ لا يوجد عرض عام للتكريمات.
const AWARD_TYPES = ["halaqa_knight", "month_knight", "first_attendee", "initiative", "custom"];
const AWARD_STATUSES = ["draft", "approved", "published", "cancelled"];
const TEMPLATE_IDS = ["classic", "modern", "crescent", "minimal"];
const PALETTES = ["teal", "gold", "night", "emerald"];

const awardSchema = new mongoose.Schema({
  type: { type: String, enum: AWARD_TYPES, required: true },
  title: { type: String, required: true, trim: true, maxlength: 80 },
  // null = على مستوى المركز
  halaqa: { type: mongoose.Schema.Types.ObjectId, ref: "Halaqa", default: null },
  period: {
    from: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    to: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  },
  student: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true },
  method: { type: String, enum: ["auto", "manual"], required: true },
  // لقطة الترشيح وقت الاختيار (الدرجة والتفصيل والأسباب) — لا تتغير لاحقًا بصمت
  scoreSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
  reason: { type: String, trim: true, maxlength: 300 },
  nominationSource: { type: String, enum: ['manual','trusted_attendance','points_rule','initiative'], default: 'manual' },
  evidenceReliable: { type: Boolean, default: false },
  adjustmentReason: { type: String, trim: true, maxlength: 300 },
  photoConsentVerified: { type: Boolean, default: false },
  status: { type: String, enum: AWARD_STATUSES, default: "draft" },
  // منع التكرار: نوع + حلقة (أو المركز) + الفترة لغير الملغى ولغير المخصص. يُزال عند الإلغاء.
  uniqueKey: { type: String, default: undefined },
  template: {
    id: { type: String, enum: TEMPLATE_IDS, default: "classic" },
    palette: { type: String, enum: PALETTES, default: "teal" },
    texts: {
      headline: { type: String, trim: true, maxlength: 60 },
      body: { type: String, trim: true, maxlength: 220 },
      footer: { type: String, trim: true, maxlength: 80 },
    },
  },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  approvedAt: Date,
  publishedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  publishedAt: Date,
  cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  cancelledAt: Date,
  cancelReason: { type: String, trim: true, maxlength: 300 },
  history: [{
    _id: false,
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    byName: String,
    action: String,
    note: String,
  }],
}, { timestamps: true });

awardSchema.index({ uniqueKey: 1 }, { unique: true, partialFilterExpression: { uniqueKey: { $type: "string" } } });
awardSchema.index({ student: 1, status: 1 });
awardSchema.index({ status: 1, createdAt: -1 });
awardSchema.index({ halaqa: 1, "period.from": -1 });

module.exports = mongoose.model("Award", awardSchema);
Object.assign(module.exports, { AWARD_TYPES, AWARD_STATUSES, TEMPLATE_IDS, PALETTES });
