// تعريف قواعد الأتمتة (Phase 07): قائمة مسموحة صريحة للأحداث والشروط والإجراءات — لا تنفيذ لأي نص أو كود من المستخدم.
const AppError = require('./appError');

const SESSION_RECIPIENTS = ['teacher', 'supervisor', 'parents', 'students', 'admins'];
const EVENTS = {
  'session.completed': { label: 'اكتمال جلسة', conditions: ['halaqas', 'attendance', 'minAbsent'], recipients: SESSION_RECIPIENTS, actions: ['notification.send', 'listening.create', 'supervision_task.create'] },
  'attendance.recorded': { label: 'تسجيل الحضور', conditions: ['halaqas', 'attendance', 'minAbsent'], recipients: SESSION_RECIPIENTS, actions: ['notification.send', 'supervision_task.create'] },
  'report.correction_requested': { label: 'طلب تصحيح تقرير', conditions: ['halaqas'], recipients: ['teacher', 'supervisor', 'admins'], actions: ['notification.send', 'supervision_task.create'] },
  'report.corrected': { label: 'تصحيح تقرير', conditions: ['halaqas'], recipients: ['teacher', 'supervisor', 'admins'], actions: ['notification.send'] },
  'listening.completed': { label: 'إكمال واجب استماع', conditions: ['halaqas'], recipients: ['teacher', 'parents', 'students', 'supervisor'], actions: ['notification.send'] },
  'improvement.completed': { label: 'إنجاز إجراء تحسين', conditions: ['halaqas'], recipients: ['teacher', 'supervisor', 'admins'], actions: ['notification.send'] },
  'training.completed': { label: 'إتمام برنامج تدريبي', conditions: [], recipients: ['trainee', 'admins'], actions: ['notification.send'] },
  'initiative.entry_approved': { label: 'اعتماد مشاركة في مبادرة', conditions: ['initiatives'], recipients: ['parents', 'students'], actions: ['notification.send'] },
  'initiative.ended': { label: 'انتهاء مبادرة', conditions: ['initiatives'], recipients: ['admins', 'teacher'], actions: ['notification.send', 'award.nominate', 'award.generate'] },
  'award.published': { label: 'نشر تكريم', conditions: ['awardTypes', 'halaqas'], recipients: ['teacher', 'supervisor', 'admins'], actions: ['notification.send'] },
  'schedule.weekly': { label: 'أسبوعيًا (السبت)', conditions: ['halaqas'], recipients: ['admins', 'teachers', 'supervisors'], actions: ['notification.send', 'period_report.generate', 'award.nominate', 'award.generate'] },
  'schedule.monthly': { label: 'شهريًا (أول الشهر)', conditions: ['halaqas'], recipients: ['admins', 'teachers', 'supervisors'], actions: ['notification.send', 'period_report.generate', 'award.nominate', 'award.generate'] },
};
const ACTIONS = {
  'notification.send': 'إرسال إشعار داخلي',
  'listening.create': 'إسناد واجب استماع',
  'period_report.generate': 'توليد التقارير الدورية',
  'award.nominate': 'ترشيح لتكريم (مسودة تنتظر الاعتماد)',
  'award.generate': 'منح تكريم ونشره تلقائيًا',
  'supervision_task.create': 'مهمة متابعة للمشرف',
};
const RECIPIENT_LABELS = { teacher: 'معلم الحلقة', supervisor: 'مشرف الحلقة', parents: 'أولياء الأمور', students: 'الطلاب', admins: 'الإدارة', teachers: 'كل المعلمين', supervisors: 'كل المشرفين', trainee: 'المتدرب' };
const ATTENDANCE = ['present', 'late', 'absent', 'excused'];
const AWARD_KINDS = ['halaqa_knight', 'month_knight', 'first_attendee'];
const PLACEHOLDERS = ['{halaqa}', '{day}', '{student}'];
const OBJECT_ID = /^[a-f\d]{24}$/i;

const ids = (v, label) => {
  if (!Array.isArray(v) || v.length > 200 || v.some((x) => !OBJECT_ID.test(String(x)))) throw new AppError(`${label} غير صحيحة`, 400);
  return [...new Set(v.map(String))];
};
const text = (v, max, label, required) => {
  if (v === undefined || v === null || v === '') { if (required) throw new AppError(`${label} مطلوب`, 400); return undefined; }
  if (typeof v !== 'string' || v.trim().length > max) throw new AppError(`${label} بحد أقصى ${max} حرف`, 400);
  return v.trim();
};

// يتحقق من القاعدة ويعيد الشروط والإعدادات المنقاة. supported=false للقيم القديمة غير المدعومة.
function validateRule({ event, action, conditions = {}, config = {} }) {
  const def = EVENTS[event];
  if (!def) throw new AppError('الحدث غير مدعوم في محرك الأتمتة', 400);
  if (!def.actions.includes(action)) throw new AppError('الإجراء غير متاح لهذا الحدث', 400);
  const c = {};
  const cin = conditions && typeof conditions === 'object' ? conditions : {};
  for (const key of Object.keys(cin)) if (!def.conditions.includes(key)) throw new AppError('شرط غير مدعوم لهذا الحدث', 400);
  if (cin.halaqas !== undefined) c.halaqas = ids(cin.halaqas, 'الحلقات');
  if (cin.initiatives !== undefined) c.initiatives = ids(cin.initiatives, 'المبادرات');
  if (cin.attendance !== undefined) {
    if (!Array.isArray(cin.attendance) || !cin.attendance.length || cin.attendance.some((x) => !ATTENDANCE.includes(x))) throw new AppError('حالات الحضور غير صحيحة', 400);
    c.attendance = [...new Set(cin.attendance)];
  }
  if (cin.minAbsent !== undefined) {
    const n = Number(cin.minAbsent);
    if (!Number.isInteger(n) || n < 1 || n > 300) throw new AppError('أقل عدد غياب غير صحيح', 400);
    c.minAbsent = n;
  }
  if (cin.awardTypes !== undefined) {
    if (!Array.isArray(cin.awardTypes) || cin.awardTypes.some((x) => !['halaqa_knight', 'month_knight', 'first_attendee', 'initiative', 'custom'].includes(x))) throw new AppError('أنواع التكريم غير صحيحة', 400);
    c.awardTypes = [...new Set(cin.awardTypes)];
  }
  const cfg = config && typeof config === 'object' ? config : {};
  let out = {};
  if (action === 'notification.send' || action === 'supervision_task.create') {
    const recipients = action === 'supervision_task.create' ? ['supervisor'] : cfg.recipients;
    if (!Array.isArray(recipients) || !recipients.length || recipients.some((r) => !def.recipients.includes(r))) throw new AppError('المستلمون غير صحيحين لهذا الحدث', 400);
    out = { recipients: [...new Set(recipients)], title: text(cfg.title, 120, 'عنوان الإشعار', true), body: text(cfg.body, 300, 'نص الإشعار') };
  } else if (action === 'listening.create') {
    const n = (v, label, min, max) => { const x = Number(v); if (!Number.isInteger(x) || x < min || x > max) throw new AppError(`${label} غير صحيح`, 400); return x; };
    if (!/^ar\.[a-z0-9._-]+$/i.test(String(cfg.reciter || ''))) throw new AppError('اختر القارئ', 400);
    const reciters = require('./reciters');
    const surah = n(cfg.surah, 'السورة', 1, 114);
    const fromAyah = n(cfg.fromAyah, 'آية البداية', 1, reciters.ayahCountOf(cfg.reciter, surah));
    if (!reciters.hasSurah(cfg.reciter, surah)) throw new AppError('هذه السورة غير متاحة بصوت هذا القارئ', 400);
    out = { reciter: String(cfg.reciter), reciterName: text(cfg.reciterName, 80, 'اسم القارئ'), surah, fromAyah, toAyah: n(cfg.toAyah ?? fromAyah, 'آية النهاية', fromAyah, reciters.ayahCountOf(cfg.reciter, surah)), repeats: n(cfg.repeats ?? 1, 'التكرار', 1, 100), dueInDays: n(cfg.dueInDays ?? 3, 'المهلة', 1, 30) };
  } else if (action === 'period_report.generate') {
    out = { publish: cfg.publish === true };
  } else if (action === 'award.nominate' || action === 'award.generate') {
    if (event.startsWith('schedule.')) {
      if (!AWARD_KINDS.includes(cfg.awardType)) throw new AppError('اختر نوع التكريم', 400);
      if (cfg.awardType === 'month_knight' && event !== 'schedule.monthly') throw new AppError('فارس الشهر يكون شهريًا فقط', 400);
      out = { awardType: cfg.awardType };
    } else out = { awardType: 'initiative' };
    // المنح التلقائي يتطلب تأكيدًا صريحًا في الإعدادات
    if (action === 'award.generate' && cfg.autoPublish !== true) throw new AppError('المنح التلقائي يتطلب تأكيد النشر التلقائي صراحة', 400);
    if (action === 'award.generate') out.autoPublish = true;
  }
  return { conditions: c, config: out };
}

const isSupported = (rule) => {
  try { validateRule(rule); return true; } catch { return false; }
};

function summary(rule) {
  const def = EVENTS[rule.event];
  if (!def) return 'قاعدة قديمة غير مدعومة — أعد إنشاءها';
  const parts = [`عند «${def.label}»`];
  if (rule.conditions?.halaqas?.length) parts.push(`في ${rule.conditions.halaqas.length} حلقة محددة`);
  if (rule.conditions?.attendance?.length) parts.push(`للطلاب: ${rule.conditions.attendance.map((a) => ({ present: 'حاضر', late: 'متأخر', absent: 'غائب', excused: 'بعذر' })[a]).join('، ')}`);
  if (rule.conditions?.minAbsent) parts.push(`إذا غاب ${rule.conditions.minAbsent} أو أكثر`);
  parts.push(`← ${ACTIONS[rule.action] || rule.action}`);
  if (rule.config?.recipients?.length) parts.push(`إلى ${rule.config.recipients.map((r) => RECIPIENT_LABELS[r]).join('، ')}`);
  return parts.join(' ');
}

module.exports = { EVENTS, ACTIONS, RECIPIENT_LABELS, PLACEHOLDERS, validateRule, isSupported, summary };
