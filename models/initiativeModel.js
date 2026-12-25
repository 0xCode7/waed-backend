const mongoose = require("mongoose");
const clock = require("../utils/clock");
const { FAJR_PLACES } = require("../utils/dailyEvaluation");

const { ObjectId } = mongoose.Schema.Types;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const METHODS = ["photo", "audio", "declaration", "text", "choice", "number", "attachment"];
const ENTRY_STATUSES = ["approved", "pending", "flagged", "rejected"];

// مبادرة تربوية قابلة لإعادة الاستخدام (أولها رجال الفجر). كل الأوقات بتوقيت المبادرة ويحسبها الخادم.
const initiativeSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  description: { type: String, trim: true, maxlength: 1000 },
  preset: { type: String, enum: ["fajr", "prayers", "wird", null], default: null },
  template: { type: String, enum: ["quran_wird", null], default: null },
  frequency: { type: String, enum: ["daily", "weekly", "once"], default: "daily" },
  targetAudiences: [{ type: String, enum: ['student','teacher','supervisor','parent','admin','all'] }],
  linkedTo: { kind: { type: String, enum: ['lesson','program','halaqa', null], default: null }, id: { type: ObjectId, default: null } },
  closesAt: Date,
  maxEntries: { type: Number, min: 1, max: 1000, default: 1 },
  formFields: [{ key: String, label: String, type: { type: String, enum: ['confirm','text','choice','number','audio','photo','attachment'] }, required: Boolean, options: [String] }],
  startDay: { type: String, required: true, match: DAY },
  endDay: { type: String, required: true, match: DAY },
  halaqas: [{ type: ObjectId, ref: "Halaqa" }],
  // طلاب إضافيون مؤهلون من خارج الحلقات المشاركة (اختياري)
  includeStudents: [{ type: ObjectId, ref: "Student" }],
  timezone: { type: String, default: "Africa/Cairo", maxlength: 60 },
  window: {
    opensAt: { type: String, match: TIME, default: "00:00" },
    closesAt: { type: String, match: TIME, default: "06:00" },
  },
  methods: { type: [{ type: String, enum: METHODS }], default: METHODS },
  // مفتوحة لأي زائر من الموقع العام بدون حساب (بعد نشرها في محتوى الموقع)
  publicJoin: { type: Boolean, default: false },
  allowParentProxy: { type: Boolean, default: true },
  requireConsent: { type: Boolean, default: true },
  // المشاركة السليمة غير المشكوك فيها تُعتمد تلقائيًا (ويبقى للمراجع رفضها)
  autoApprove: { type: Boolean, default: true },
  points: {
    perDay: { type: Number, min: 0, max: 100, default: 1 },
    streakBonus: {
      every: { type: Number, min: 0, max: 365, default: 0 },
      bonus: { type: Number, min: 0, max: 100, default: 0 },
    },
  },
  mediaRetentionDays: { type: Number, min: 1, max: 90, default: 14 },
  // مبادرة الفجر: «نداء الفجر» تلقائي بعد الأذان بدقائق في غرف الحلقات + إشعار لولي الأمر
  call: {
    enabled: { type: Boolean, default: true },
    offsetMinutes: { type: Number, min: 0, max: 120, default: 10 },
    lat: { type: Number, min: -60, max: 60, default: 30.0444 },
    lng: { type: Number, min: -180, max: 180, default: 31.2357 },
  },
  leaderboard: { enabled: { type: Boolean, default: false }, mode: { type: String, enum: ['individual','halaqa'], default: 'individual' }, shortNames: { type: Boolean, default: true } },
  status: { type: String, enum: ["draft", "active", "ended"], default: "draft" },
  createdBy: { type: ObjectId, ref: "User" },
}, { timestamps: true });
initiativeSchema.index({ status: 1, startDay: 1 });

// موافقة ولي الأمر على مشاركة الابن ورفع الصور/الصوت
const consentSchema = new mongoose.Schema({
  initiative: { type: ObjectId, ref: "Initiative", required: true },
  student: { type: ObjectId, ref: "Student", required: true },
  parent: { type: ObjectId, ref: "User", required: true },
  participate: { type: Boolean, default: false },
  media: { type: Boolean, default: false },
}, { timestamps: true });
consentSchema.index({ initiative: 1, student: 1 }, { unique: true });

// محاولة مشاركة: رمز مؤقت لمرة واحدة مرتبط بالطالب واليوم والمبادرة
const attemptSchema = new mongoose.Schema({
  initiative: { type: ObjectId, ref: "Initiative", required: true },
  student: { type: ObjectId, ref: "Student", required: true },
  user: { type: ObjectId, ref: "User", required: true },
  day: { type: String, required: true, match: DAY },
  code: { type: String, required: true },
  nonce: { type: String, required: true, select: false },
  expiresAt: { type: Date, required: true },
  usedAt: { type: Date, default: null },
  media: { type: ObjectId, ref: "InitiativeMedia", default: null },
}, { timestamps: { createdAt: true, updatedAt: false } });
attemptSchema.index({ initiative: 1, student: 1, day: 1 });

const entrySchema = new mongoose.Schema({
  initiative: { type: ObjectId, ref: "Initiative", required: true },
  student: { type: ObjectId, ref: "Student", required: true },
  halaqa: { type: ObjectId, ref: "Halaqa", default: null },
  day: { type: String, required: true, match: DAY },
  method: { type: String, enum: METHODS, required: true },
  // مبادرة الفجر: أين صلّى الطالب (أساس درجة الفجر في تقييم اليوم)
  prayerPlace: { type: String, enum: [...FAJR_PLACES, null], default: null },
  media: { type: ObjectId, ref: "InitiativeMedia", default: null },
  attempt: { type: ObjectId, ref: "InitiativeAttempt", required: true },
  submittedBy: { type: ObjectId, ref: "User", required: true },
  submittedRole: { type: String, enum: ["student", "parent"], required: true },
  submittedAt: { type: Date, required: true },
  // دقائق اليوم المحلية لوقت الإرسال (لقاعدة التعادل)
  localMinutes: { type: Number, min: 0, max: 1439 },
  status: { type: String, enum: ENTRY_STATUSES, required: true },
  flags: [{ type: String, enum: ["duplicate_file", "similar_image", "scan_not_clean", "infected"] }],
  reviewReason: { type: String, trim: true, maxlength: 300 },
  reviewedBy: { type: ObjectId, ref: "User" },
  reviewedAt: { type: Date },
  history: [{
    _id: false, at: Date, by: { type: ObjectId, ref: "User" }, byName: String, from: String, to: String, reason: String,
  }],
}, { timestamps: true });
entrySchema.index({ initiative: 1, student: 1, day: 1 }, { unique: true });
entrySchema.index({ initiative: 1, status: 1, day: -1 });

// وسائط الإثبات: ملف في التخزين المحمي (خارج الكود)، لا يُعرض إلا للمراجعين وبعد الفحص
const mediaSchema = new mongoose.Schema({
  initiative: { type: ObjectId, ref: "Initiative", required: true },
  student: { type: ObjectId, ref: "Student", required: true },
  attempt: { type: ObjectId, ref: "InitiativeAttempt", required: true },
  uploader: { type: ObjectId, ref: "User", required: true },
  kind: { type: String, enum: ["image", "audio"], required: true },
  mime: { type: String, required: true },
  size: { type: Number, required: true },
  storageKey: { type: String, required: true },
  sha256: { type: String, required: true },
  // بصمة تقريبية من الجهاز (غير موثوقة) — للتنبيه بالمراجعة فقط
  aHash: { type: String, match: /^[0-9a-f]{16}$/, default: null },
  scanStatus: { type: String, enum: ["pending", "clean", "infected", "failed"], default: "pending" },
  scanResult: { type: String, maxlength: 200 },
  scanAttempts: { type: Number, default: 0 },
  purgedAt: { type: Date, default: null },
  purgeReason: { type: String, maxlength: 40 },
  // وقت الرفع بساعة الخادم الموحدة (أساس مدة الاحتفاظ)
}, { timestamps: { createdAt: true, updatedAt: false, currentTime: () => clock.now() } });
mediaSchema.index({ storageKey: 1 }, { unique: true });
mediaSchema.index({ sha256: 1 });
mediaSchema.index({ initiative: 1, student: 1 });
mediaSchema.index({ purgedAt: 1, createdAt: 1 });

module.exports = {
  Initiative: mongoose.model("Initiative", initiativeSchema),
  InitiativeConsent: mongoose.model("InitiativeConsent", consentSchema),
  InitiativeAttempt: mongoose.model("InitiativeAttempt", attemptSchema),
  InitiativeEntry: mongoose.model("InitiativeEntry", entrySchema),
  InitiativeMedia: mongoose.model("InitiativeMedia", mediaSchema),
  METHODS,
  ENTRY_STATUSES,
};
