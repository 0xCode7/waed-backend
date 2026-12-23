const mongoose = require('mongoose');
const { Schema } = mongoose;
const O = Schema.Types.ObjectId;

const formField = new Schema({ key: { type: String, required: true, trim: true }, label: { type: String, required: true, trim: true }, type: { type: String, enum: ['text','number','boolean','choice','rating','checklist'], required: true }, required: { type: Boolean, default: false }, options: [String], weight: { type: Number, min: 0, default: 0 }, min: Number, max: Number, allowNA: { type: Boolean, default: false }, order: { type: Number, default: 0 } }, { _id: false });
const section = new Schema({ title: { type: String, required: true }, order: { type: Number, default: 0 }, fields: [formField] }, { _id: false });
const formTemplateSchema = new Schema({ name: { type: String, required: true, trim: true }, purpose: { type: String, enum: ['pre_session','post_session','supervision','general'], default: 'general' }, status: { type: String, enum: ['draft','published','archived'], default: 'draft' }, mandatory: { type: Boolean, default: false }, audience: [{ type: String, enum: ['teacher','supervisor','halaqa','program'] }], currentVersion: { type: Number, default: 1 }, versions: [{ version: Number, sections: [section], publishedAt: Date }], createdBy: { type: O, ref: 'User', required: true } }, { timestamps: true });
formTemplateSchema.index({ status: 1, purpose: 1 });

const formResponseSchema = new Schema({ template: { type: O, ref: 'FormTemplate', required: true }, version: { type: Number, required: true }, respondent: { type: O, ref: 'User', required: true }, subject: { kind: { type: String, enum: ['user','halaqa','session','program'] }, id: O }, answers: [{ key: String, value: Schema.Types.Mixed, na: Boolean }], score: Number, submittedAt: { type: Date, default: Date.now }, visit: { type: O, ref: 'SupervisionVisit' } }, { timestamps: true });
formResponseSchema.index({ respondent: 1, createdAt: -1 });
formResponseSchema.index({ 'subject.id': 1, createdAt: -1 });

const listeningSchema = new Schema({ student: { type: O, ref: 'Student', required: true }, halaqa: { type: O, ref: 'Halaqa', required: true }, assignedBy: { type: O, ref: 'User', required: true }, reciter: { type: String, required: true }, reciterName: String, style: { type: String, enum: ['murattal','muallim'], default: 'murattal' }, surah: { type: Number, min: 1, max: 114, required: true }, fromAyah: { type: Number, min: 1, required: true }, toAyah: { type: Number, min: 1, required: true }, repeats: { type: Number, min: 1, max: 100, default: 1 }, completedRepeats: { type: Number, min: 0, default: 0 }, currentAyah: Number, currentTime: { type: Number, min: 0, default: 0 }, dueAt: Date, completedAt: Date, idempotencyKey: String,
  // Phase 07a: بداية الدورة الحالية (من الخادم) لرفض اكتمال أسرع من الحد الأدنى، وآخر تقدم، والإلغاء
  roundStartedAt: Date, roundAyah: Number, roundAyahAt: Date, lastProgressAt: Date, cancelledAt: Date, cancelledBy: { type: O, ref: 'User' } }, { timestamps: true });
listeningSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
listeningSchema.index({ student: 1, dueAt: 1 });
listeningSchema.index({ halaqa: 1, createdAt: -1 });
listeningSchema.index({ student: 1, createdAt: -1 });

const supervisionSchema = new Schema({ supervisor: { type: O, ref: 'User', required: true }, teacher: { type: O, ref: 'User', required: true }, halaqa: { type: O, ref: 'Halaqa' }, session: { type: O, ref: 'HalaqaReport' }, program: { type: O, ref: 'Program' }, mode: { type: String, enum: ['field','online'], required: true }, formResponse: { type: O, ref: 'FormResponse' }, observations: String, recommendations: String, internalNotes: String, visibleToTeacher: String, improvement: [{ action: String, owner: { type: O, ref: 'User' }, dueAt: Date, status: { type: String, enum: ['open','done'], default: 'open' }, completedAt: Date, completedBy: { type: O, ref: 'User' } }] }, { timestamps: true });

supervisionSchema.index({ teacher: 1, createdAt: -1 });
supervisionSchema.index({ supervisor: 1, createdAt: -1 });

// قيم قديمة (Phase 06) تبقى مقبولة في المخطط للتوافق، لكنها غير مدعومة في المحرك ولا يمكن تفعيلها (utils/automationRules)
const AUTOMATION_EVENTS = ['session.completed','attendance.recorded','report.correction_requested','report.corrected','listening.completed','improvement.completed','training.completed','initiative.entry_approved','initiative.ended','award.published','schedule.weekly','schedule.monthly',
  'student_report.approved','attendance.completed','evaluation.approved','program.completed','award.approved'];
const AUTOMATION_ACTIONS = ['notification.send','listening.create','period_report.generate','award.nominate','award.generate','supervision_task.create','summary.publish','private_report.send'];
const automationRuleSchema = new Schema({ name: { type: String, required: true }, enabled: { type: Boolean, default: false }, event: { type: String, enum: AUTOMATION_EVENTS, required: true }, action: { type: String, enum: AUTOMATION_ACTIONS, required: true }, config: Schema.Types.Mixed,
  // Phase 07: شروط من قائمة مسموحة، والتفعيل الصريح بعد التحقق (القواعد القديمة بلا activatedAt لا تُنفذ أبدًا)
  conditions: Schema.Types.Mixed, activatedAt: Date, activatedBy: { type: O, ref: 'User' }, lastRunAt: Date, lastStatus: String, runCount: { type: Number, default: 0 }, failCount: { type: Number, default: 0 },
  createdBy: { type: O, ref: 'User', required: true } }, { timestamps: true });
automationRuleSchema.index({ event: 1, enabled: 1 });
const automationRunSchema = new Schema({ rule: { type: O, ref: 'AutomationRule', required: true }, eventId: { type: String, required: true }, status: { type: String, enum: ['pending','running','succeeded','failed'], default: 'pending' }, attempts: { type: Number, default: 0 }, error: String, result: Schema.Types.Mixed,
  event: String, payload: Schema.Types.Mixed, startedAt: Date, finishedAt: Date, nextAttemptAt: Date }, { timestamps: true });
automationRunSchema.index({ status: 1, nextAttemptAt: 1 });
automationRunSchema.index({ rule: 1, createdAt: -1 });
automationRunSchema.index({ rule: 1, eventId: 1 }, { unique: true });

module.exports = {
  FormTemplate: mongoose.model('FormTemplate', formTemplateSchema), FormResponse: mongoose.model('FormResponse', formResponseSchema),
  ListeningAssignment: mongoose.model('ListeningAssignment', listeningSchema), SupervisionVisit: mongoose.model('SupervisionVisit', supervisionSchema),
  AutomationRule: mongoose.model('AutomationRule', automationRuleSchema), AutomationRun: mongoose.model('AutomationRun', automationRunSchema),
  AUTOMATION_EVENTS, AUTOMATION_ACTIONS,
};
