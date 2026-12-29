// WAED Live (Phase 08): اجتماع/جلسة مباشرة واحدة لكل أنواع الغرف، ومشاركات الحضور، وصندوق أحداث الوسائط الوارد.
// الوسائط نفسها (الصوت والصورة) على خادم LiveKit المنفصل؛ هنا فقط الهوية والصلاحيات والحالة والحضور.
const mongoose = require('mongoose');

const { Schema } = mongoose;
const O = Schema.Types.ObjectId;

const MEETING_TYPES = ['halaqa', 'recitation_individual', 'recitation_group', 'staff', 'temporary'];
const MEETING_STATUS = ['scheduled', 'live', 'ended', 'cancelled'];

const person = { user: { type: O, ref: 'User', required: true }, name: String, at: { type: Date, default: Date.now }, _id: false };

const meetingSchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, trim: true, maxlength: 1000 },
  type: { type: String, enum: MEETING_TYPES, required: true },
  status: { type: String, enum: MEETING_STATUS, default: 'scheduled' },
  // التوقيت: وقت البداية المخطط (UTC) والمدة المتوقعة والمنطقة الزمنية للعرض
  scheduledStart: { type: Date, required: true },
  durationMin: { type: Number, min: 5, max: 360, default: 60 },
  timezone: { type: String, default: 'Africa/Cairo' },
  expiresAt: Date, // الاجتماعات المؤقتة
  series: { type: O }, // تكرار أسبوعي: نفس المعرف لكل المواعيد
  host: { type: O, ref: 'User', required: true },
  cohosts: [{ type: O, ref: 'User' }],
  createdBy: { type: O, ref: 'User', required: true },
  halaqa: { type: O, ref: 'Halaqa', default: null },
  // ربط بجلسة تعليمية (HalaqaReport) — جلسة مباشرة واحدة لكل جلسة تعليمية
  session: { type: O, ref: 'HalaqaReport', default: null },
  // موعد أُنشئ تلقائيًا لحلقة أونلاين: <الحلقة>:<اليوم>، ووقته الأصلي (لمعرفة لو المضيف عدّله)
  autoKey: String,
  autoStart: Date,
  invitedUsers: [{ type: O, ref: 'User' }], // طاقم أو مدعوون صريحون
  invitedStudents: [{ type: O, ref: 'Student' }], // التسميع الفردي/الجماعي
  audienceRoles: [{ type: String, enum: ['admin', 'supervisor', 'teacher'] }], // اجتماعات الطاقم: أدوار مدعوة كاملة
  settings: {
    waitingRoom: { type: Boolean, default: false },
    // ولي الأمر يدخل مرافقًا لابنه المدعو (بتسمية واضحة). الافتراضي: مفعّل للتسميع الفردي فقط (يحدده الـcontroller)، ويغيره المضيف لكل اجتماع
    allowParents: { type: Boolean, default: false },
    studentVideo: { type: Boolean, default: false }, // الافتراضي صوت فقط لتوفير البيانات
    studentScreenShare: { type: Boolean, default: false },
    chat: { type: Boolean, default: true },
    speakingMode: { type: String, enum: ['open', 'restricted'], default: 'open' },
    maxParticipants: { type: Number, min: 2, max: 300, default: 60 },
  },
  // الحالة الحية (يكتبها الخادم فقط)
  state: {
    version: { type: Number, default: 0 },
    locked: { type: Boolean, default: false },
    waiting: [person],
    admitted: [{ type: O, ref: 'User' }],
    removed: [{ user: { type: O, ref: 'User' }, at: Date, by: { type: O, ref: 'User' }, _id: false }],
    hands: [person],
    queue: [person], // دور التسميع
    currentReciter: { type: O, ref: 'User', default: null },
    speakers: [{ type: O, ref: 'User' }], // مأذون لهم بالتحدث في الوضع المقيد
    videoBlocked: [{ type: O, ref: 'User' }],
    reference: { surah: Number, ayah: Number, page: Number }, // مرجع المعلم في المصحف
    // غرف داخل الاجتماع: فارغة = الكل معًا. من ليس في غرفة فهو في الغرفة الرئيسية، والمدير يدخل أي غرفة
    breakouts: [{ name: { type: String, maxlength: 40 }, members: [{ type: O, ref: 'User' }] }],
    announcer: { type: O, ref: 'User', default: null }, // مدير صوته يصل لكل الغرف الآن
  },
  roomName: { type: String, unique: true, sparse: true },
  startedAt: Date,
  startedBy: { type: O, ref: 'User' },
  endedAt: Date,
  endedBy: { type: O, ref: 'User' },
  endReason: { type: String, enum: ['host', 'empty', 'expired', 'stale', 'media'] },
  lastActivityAt: Date,
  reminderSentAt: Date,
  lateAlertFor: Date, // الموعد الذي أُرسل عنه تنبيه «لم يبدأ» (إعادة الجدولة تسمح بتنبيه جديد)
  attendanceReviewedAt: Date,
  attendanceReviewedBy: { type: O, ref: 'User' },
}, { timestamps: true });

meetingSchema.index({ status: 1, scheduledStart: 1 });
meetingSchema.index({ halaqa: 1, scheduledStart: -1 });
meetingSchema.index({ autoKey: 1 }, { unique: true, partialFilterExpression: { autoKey: { $type: 'string' } } });
meetingSchema.index({ host: 1, scheduledStart: -1 });
meetingSchema.index({ invitedUsers: 1 });
meetingSchema.index({ invitedStudents: 1 });
meetingSchema.index({ session: 1 }, { unique: true, partialFilterExpression: { session: { $type: 'objectId' }, status: { $in: ['scheduled', 'live'] } } });

// حضور الاتصال: فترات الاتصال الفعلية من أحداث الخادم (ليست الحضور الرسمي في الجلسة)
const participationSchema = new Schema({
  meeting: { type: O, ref: 'LiveMeeting', required: true },
  user: { type: O, ref: 'User', required: true },
  name: String,
  role: String,
  moderator: { type: Boolean, default: false },
  companion: { type: Boolean, default: false }, // ولي أمر مرافق
  students: [{ type: O, ref: 'Student' }], // الطالب (حسابه) أو الأبناء المرافقون (ولي الأمر)
  intervals: [{ joinedAt: Date, leftAt: Date, source: { type: String, enum: ['webhook', 'reconcile', 'end'] }, _id: false }],
  firstJoinAt: Date,
  lastLeaveAt: Date,
  totalSeconds: { type: Number, default: 0 },
  joinCount: { type: Number, default: 0 },
  disconnects: { type: Number, default: 0 },
}, { timestamps: true });
participationSchema.index({ meeting: 1, user: 1 }, { unique: true });
participationSchema.index({ 'intervals.leftAt': 1 });

// صندوق الأحداث الوارد: كل webhook يُحفظ أولًا (فريد بمعرفه) ثم يُعالج؛ لا يضيع حدث مع إعادة التشغيل
const eventSchema = new Schema({
  eventId: { type: String, required: true, unique: true },
  event: { type: String, required: true },
  room: String,
  identity: String,
  occurredAt: Date,
  payload: Schema.Types.Mixed,
  status: { type: String, enum: ['pending', 'processed', 'ignored', 'failed'], default: 'pending' },
  attempts: { type: Number, default: 0 },
  error: String,
  processedAt: Date,
}, { timestamps: true });
eventSchema.index({ status: 1, createdAt: 1 });
eventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 }); // 30 يومًا

const LiveMeeting = mongoose.model('LiveMeeting', meetingSchema);
const LiveParticipation = mongoose.model('LiveParticipation', participationSchema);
const LiveEvent = mongoose.model('LiveEvent', eventSchema);

module.exports = { LiveMeeting, LiveParticipation, LiveEvent, MEETING_TYPES, MEETING_STATUS };
