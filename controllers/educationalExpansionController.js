const { FormTemplate, FormResponse, SupervisionVisit, AutomationRule, AutomationRun } = require('../models/educationalExpansionModel');
const Halaqa = require('../models/halaqaModel');
const AppError = require('../utils/appError');
const audit = require('../utils/audit');
const { assertObjectId } = require('../utils/validation');
const { scoreAnswers } = require('../utils/formScoring');
const { canRespond, checkSubject, checkAnswers } = require('../utils/formRules');
const { pageParams, paginate } = require('../utils/paginate');
const { notify } = require('../utils/notify');
const automation = require('../utils/automationEngine');
const reciters = require('../utils/reciters');
const object = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
const userId = (req) => req.user._id;

// catalog=2: القراء المفحوصون بتوقيت الآيات (utils/reciters). بدونها تبقى القائمة السابقة للنسخ القديمة المثبتة من الواجهة.
exports.audioCatalog = async (req, res) => {
  // catalog=3: كل الروايات. catalog=2: حفص فقط، لنسخ الواجهة التي لا تعرف ترقيم الروايات الأخرى
  if (['2', '3'].includes(req.query.catalog)) {
    const data = req.query.catalog === '3' ? reciters.catalog : reciters.catalog.filter((x) => x.riwayah === 'hafs');
    return res.set('Cache-Control', 'public, max-age=3600').json({ success: true, data });
  }
  const response = await fetch('https://api.alquran.cloud/v1/edition/format/audio');
  if (!response.ok) throw new AppError('تعذر تحميل قائمة القراء', 502);
  const body = await response.json();
  const q = String(req.query.q || '').toLowerCase();
  const data = (body.data || []).filter((x) => x.language === 'ar' && x.type === 'versebyverse').filter((x) => !q || `${x.name} ${x.englishName} ${x.identifier}`.toLowerCase().includes(q)).map((x) => ({ id: x.identifier, name: x.name, englishName: x.englishName, style: /teacher|muallim/i.test(`${x.name} ${x.englishName}`) ? 'muallim' : 'murattal', riwayah: 'hafs' }));
  res.set('Cache-Control', 'private, max-age=300').json({ success: true, data });
};
// GET /education-v2/audio/timings?edition=ar.mp3quran.123&surah=2 — رابط السورة وبداية/نهاية كل آية بالمللي ثانية
exports.audioTimings = async (req, res) => {
  const data = await reciters.timings(String(req.query.edition || ''), Number(req.query.surah));
  res.set('Cache-Control', 'public, max-age=86400').json({ success: true, data });
};
exports.audioTrack = async (req, res) => {
  const edition = String(req.query.edition || ''); const ayah = Number(req.query.ayah);
  if (!/^ar\.[a-z0-9._-]+$/i.test(edition) || !Number.isInteger(ayah) || ayah < 1 || ayah > 6236 || reciters.isTimed(edition)) throw new AppError('بيانات المقطع غير صحيحة', 400);
  res.json({ success: true, data: { provider: 'alquran-cloud', url: `https://cdn.islamic.network/quran/audio/${reciters.bitrateOf(edition)}/${edition}/${ayah}.mp3`, edition, ayah } });
};

exports.listForms = async (req, res) => res.json({ success: true, data: await FormTemplate.find(req.user.role === 'admin' ? {} : { status: 'published' }).sort('-updatedAt').lean() });
exports.createForm = async (req, res) => { const b = object(req.body); const item = await FormTemplate.create({ name: b.name, purpose: b.purpose, audience: b.audience, mandatory: false, status: 'draft', versions: [{ version: 1, sections: b.sections || [] }], createdBy: userId(req) }); res.status(201).json({ success: true, data: item }); };
exports.updateForm = async (req, res) => {
  const item = await FormTemplate.findById(req.params.id); if (!item) throw new AppError('النموذج غير موجود', 404);
  const b = object(req.body); const before = { name: item.name, purpose: item.purpose, status: item.status, mandatory: item.mandatory, currentVersion: item.currentVersion };
  if (b.sections) { item.currentVersion += 1; item.versions.push({ version: item.currentVersion, sections: b.sections }); }
  ['name','purpose','status','mandatory'].forEach((k) => { if (b[k] !== undefined) item[k] = b[k]; });
  // تاريخ نشر الإصدار الحالي (أول مرة يُنشر فيها)
  if (item.status === 'published') { const v = item.versions.find((x) => x.version === item.currentVersion); if (v && !v.publishedAt) v.publishedAt = new Date(); }
  await item.save();
  await audit.record(req.user, { action: 'form.update', entity: { type: 'form', id: item._id, label: item.name }, summary: `تعديل النموذج ${item.name}`, changes: audit.diff(before, item.toObject(), ['name', 'purpose', 'status', 'mandatory', 'currentVersion']) });
  res.json({ success: true, data: item });
};
// POST /education-v2/forms/:id/responses — التعبئة حسب نوع النموذج والدور، والموضوع ضمن النطاق، والإجابات مطابقة للإصدار المنشور
exports.submitForm = async (req, res) => {
  const template = await FormTemplate.findOne({ _id: assertObjectId(req.params.id, 'النموذج غير موجود'), status: 'published' });
  if (!template) throw new AppError('النموذج غير منشور', 400);
  if (!canRespond(template, req.user.role)) throw new AppError('هذا النموذج غير مخصص لدورك', 403);
  const version = template.versions.find((x) => x.version === template.currentVersion);
  if (!version) throw new AppError('إصدار النموذج غير متاح', 409);
  const answers = checkAnswers(version.sections, req.body?.answers);
  const subject = await checkSubject(req.body?.subject, req.user);
  const item = await FormResponse.create({ template, version: template.currentVersion, respondent: userId(req), subject, answers, score: scoreAnswers(version.sections, answers) });
  res.status(201).json({ success: true, data: item });
};

// ===== سجل التقييمات =====
const supervisedTeacherIds = (req) => Halaqa.distinct('teacher', { supervisor: userId(req) });

// الإدارة: الكل. المشرف: ما أرسله + تقييمات معلمي حلقاته (ذاتية أو عنهم). المعلم: ما أرسله فقط.
async function responseScope(req) {
  if (req.user.role === 'admin') return {};
  if (req.user.role === 'supervisor') {
    const teachers = await supervisedTeacherIds(req);
    return { $or: [{ respondent: userId(req) }, { respondent: { $in: teachers } }, { 'subject.kind': 'user', 'subject.id': { $in: teachers } }] };
  }
  if (req.user.role === 'teacher') return { respondent: userId(req) };
  throw new AppError('ليس لديك صلاحية', 403);
}
const PURPOSES = ['pre_session', 'post_session', 'supervision', 'general'];
const responseRow = (r, names) => ({
  _id: r._id, template: r.template ? { _id: r.template._id, name: r.template.name, purpose: r.template.purpose } : null, version: r.version,
  respondent: r.respondent ? { _id: r.respondent._id, name: r.respondent.name, role: r.respondent.role } : null,
  subject: r.subject?.kind ? { kind: r.subject.kind, id: r.subject.id, name: names.get(String(r.subject.id)) || null } : null,
  score: r.score ?? null, visit: r.visit || null, submittedAt: r.submittedAt || r.createdAt,
});
async function subjectNames(rows) {
  const users = rows.filter((r) => r.subject?.kind === 'user').map((r) => r.subject.id);
  const halaqas = rows.filter((r) => r.subject?.kind === 'halaqa').map((r) => r.subject.id);
  const User = require('../models/userModel');
  const [u, h] = await Promise.all([users.length ? User.find({ _id: { $in: users } }).select('name').lean() : [], halaqas.length ? Halaqa.find({ _id: { $in: halaqas } }).select('name').lean() : []]);
  return new Map([...u, ...h].map((x) => [String(x._id), x.name]));
}
// GET /education-v2/responses?purpose=&form=
exports.listResponses = async (req, res) => {
  const filter = await responseScope(req);
  if (typeof req.query.form === 'string' && req.query.form) filter.template = assertObjectId(req.query.form, 'النموذج غير صحيح');
  if (PURPOSES.includes(req.query.purpose)) filter.template = { $in: await FormTemplate.find({ purpose: req.query.purpose, ...(filter.template ? { _id: filter.template } : {}) }).distinct('_id') };
  const result = await paginate(FormResponse, filter, pageParams(req.query), { buildQuery: (q) => q.select('-answers').populate('template', 'name purpose').populate('respondent', 'name role') });
  const names = await subjectNames(result.data);
  res.json({ success: true, data: result.data.map((r) => responseRow(r, names)), pagination: result.pagination });
};
// GET /education-v2/responses/:id — مع أسئلة الإصدار الذي أُجيب عليه
exports.getResponse = async (req, res) => {
  const r = await FormResponse.findOne({ _id: assertObjectId(req.params.id, 'التقييم غير موجود'), ...(await responseScope(req)) }).populate('template').populate('respondent', 'name role').lean();
  if (!r) throw new AppError('التقييم غير موجود أو ليس ضمن صلاحياتك', 404);
  const version = r.template?.versions?.find((v) => v.version === r.version);
  const names = await subjectNames([r]);
  res.json({ success: true, data: { ...responseRow(r, names), sections: version?.sections || [], answers: r.answers } });
};

// ===== المتابعة الإشرافية =====
// الإدارة: الكل. المشرف: زياراته. المعلم: الزيارات عنه فقط وبدون الملاحظات الداخلية.
function visitScope(req) {
  if (req.user.role === 'admin') return {};
  if (req.user.role === 'supervisor') return { supervisor: userId(req) };
  if (req.user.role === 'teacher') return { teacher: userId(req) };
  throw new AppError('ليس لديك صلاحية', 403);
}
const VISIT_POPULATE = [{ path: 'teacher', select: 'name' }, { path: 'supervisor', select: 'name' }, { path: 'halaqa', select: 'name' }, { path: 'formResponse', select: 'score template version', populate: { path: 'template', select: 'name' } }];
// المعلم: بدون الملاحظات الداخلية وبدون تفاصيل التقييم الإشرافي (يرى فقط أن الزيارة مرفق بها تقييم)
const visitView = (v, req) => { if (req.user.role !== 'teacher') return v; const { internalNotes, formResponse, ...rest } = v; return { ...rest, hasEvaluation: Boolean(formResponse) }; };

exports.listVisits = async (req, res) => {
  const result = await paginate(SupervisionVisit, visitScope(req), pageParams(req.query), { buildQuery: (q) => q.populate(VISIT_POPULATE) });
  res.json({ success: true, data: result.data.map((v) => visitView(v, req)), pagination: result.pagination });
};
exports.getVisit = async (req, res) => {
  const v = await SupervisionVisit.findOne({ _id: assertObjectId(req.params.id, 'الزيارة غير موجودة'), ...visitScope(req) }).populate(VISIT_POPULATE).lean();
  if (!v) throw new AppError('الزيارة غير موجودة أو ليس ضمن صلاحياتك', 404);
  res.json({ success: true, data: visitView(v, req) });
};
const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const parseDue = (v) => { if (!v) return undefined; const d = new Date(v); if (Number.isNaN(d.getTime())) throw new AppError('موعد الإجراء غير صحيح', 400); return d; };

// المشرف ينشئ زيارة لحلقة يشرف عليها؛ المعلم يُشتق من الحلقة. النموذج المرفق يجب أن يكون من إرساله ولم يُربط بزيارة أخرى.
exports.createVisit = async (req, res) => {
  const b = object(req.body);
  if (!['field', 'online'].includes(b.mode)) throw new AppError('نوع المتابعة غير صحيح', 400);
  let teacher; let halaqa;
  if (b.halaqa) {
    halaqa = await Halaqa.findOne({ _id: assertObjectId(String(b.halaqa), 'الحلقة غير صحيحة'), supervisor: userId(req) }).select('teacher').lean();
    if (!halaqa) throw new AppError('الحلقة ليست ضمن إشرافك', 403);
    if (b.teacher && String(b.teacher) !== String(halaqa.teacher)) throw new AppError('المعلم لا يطابق معلم الحلقة', 400);
    teacher = halaqa.teacher;
  } else {
    teacher = assertObjectId(String(b.teacher || ''), 'اختر المعلم');
    if (!(await Halaqa.exists({ teacher, supervisor: userId(req) }))) throw new AppError('المعلم ليس ضمن إشرافك', 403);
  }
  let response = null;
  if (b.formResponse) {
    response = await FormResponse.findOne({ _id: assertObjectId(String(b.formResponse), 'التقييم غير صحيح'), respondent: userId(req), visit: { $exists: false } }).populate('template', 'purpose');
    if (!response || response.template?.purpose !== 'supervision') throw new AppError('نموذج التقييم المرفق غير صالح', 400);
  }
  const improvement = (Array.isArray(b.improvement) ? b.improvement : []).slice(0, 20).map((i) => {
    const action = text(object(i).action, 300); if (!action) throw new AppError('اكتب نص الإجراء', 400);
    return { action, dueAt: parseDue(i.dueAt), owner: teacher, status: 'open' };
  });
  const item = await SupervisionVisit.create({
    supervisor: userId(req), teacher, halaqa: halaqa?._id, mode: b.mode, formResponse: response?._id,
    observations: text(b.observations, 3000), recommendations: text(b.recommendations, 3000), internalNotes: text(b.internalNotes, 2000), visibleToTeacher: text(b.visibleToTeacher, 2000), improvement,
  });
  if (response) { response.visit = item._id; await response.save(); }
  // إشعار المعلم بالزيارة وإجراءات التحسين — بدون الملاحظات الداخلية أو تفاصيل التقييم
  await notify([{
    user: teacher, type: 'supervision', key: `supervision:visit:${item._id}`,
    title: b.mode === 'field' ? 'زيارة إشرافية جديدة' : 'متابعة إشرافية جديدة',
    body: improvement.length ? `أضاف المشرف ${improvement.length} إجراء في خطة التحسين` : (item.visibleToTeacher ? 'توجد رسالة من المشرف' : 'اطّلع على تفاصيل الزيارة'),
    link: '/dashboard/education?tab=supervision',
  }]);
  res.status(201).json({ success: true, data: await SupervisionVisit.findById(item._id).populate(VISIT_POPULATE).lean() });
};

// PATCH /education-v2/supervision/:id/improvement/:actionId { status?, action?, dueAt? }
// المعلم صاحب الزيارة: الحالة فقط. المشرف صاحب الزيارة أو الإدارة: الحالة والنص والموعد (مع سجل تدقيق).
exports.updateImprovement = async (req, res) => {
  const visit = await SupervisionVisit.findOne({ _id: assertObjectId(req.params.id, 'الزيارة غير موجودة'), ...visitScope(req) });
  if (!visit) throw new AppError('الزيارة غير موجودة أو ليس ضمن صلاحياتك', 404);
  const action = visit.improvement.id(assertObjectId(req.params.actionId, 'الإجراء غير موجود'));
  if (!action) throw new AppError('الإجراء غير موجود', 404);
  const b = object(req.body); const before = { status: action.status, action: action.action, dueAt: action.dueAt };
  if (req.user.role === 'teacher' && (b.action !== undefined || b.dueAt !== undefined)) throw new AppError('يمكنك تحديث حالة الإجراء فقط', 403);
  if (b.status !== undefined) {
    if (!['open', 'done'].includes(b.status)) throw new AppError('حالة الإجراء غير صحيحة', 400);
    action.status = b.status;
    if (b.status === 'done') { action.completedAt = new Date(); action.completedBy = userId(req); } else { action.completedAt = undefined; action.completedBy = undefined; }
  }
  if (b.action !== undefined) { const v = text(b.action, 300); if (!v) throw new AppError('اكتب نص الإجراء', 400); action.action = v; }
  if (b.dueAt !== undefined) action.dueAt = b.dueAt ? parseDue(b.dueAt) : undefined;
  await visit.save();
  // إنجاز المعلم لإجراء: إشعار المشرف صاحب الزيارة (مرة واحدة لكل إجراء)
  if (before.status !== 'done' && action.status === 'done') automation.emit('improvement.completed', { action: action._id, visit: visit._id, halaqa: visit.halaqa });
  if (req.user.role === 'teacher' && before.status !== 'done' && action.status === 'done') {
    await notify([{ user: visit.supervisor, type: 'supervision', key: `supervision:done:${action._id}`, title: 'أنجز المعلم إجراء تحسين', body: action.action, link: '/dashboard/education?tab=development' }]);
  }
  if (req.user.role !== 'teacher') {
    await audit.record(req.user, { action: 'supervision.improvement', entity: { type: 'supervision_visit', id: visit._id, label: action.action }, summary: `تحديث إجراء في خطة تحسين: ${action.action}`, changes: audit.diff(before, { status: action.status, action: action.action, dueAt: action.dueAt }, ['status', 'action', 'dueAt']) });
  }
  const fresh = await SupervisionVisit.findById(visit._id).populate(VISIT_POPULATE).lean();
  res.json({ success: true, data: visitView(fresh, req) });
};
// ===== الأتمتة (Phase 07): قواعد من قائمة مسموحة، تفعيل صريح بعد التحقق، سجل تنفيذ، إعادة محاولة ومحاكاة =====
const rulesDef = require('../utils/automationRules');
const engine = require('../utils/automationEngine');
const ruleView = (r) => {
  const supported = rulesDef.isSupported(r);
  return { ...r, summary: rulesDef.summary(r), supported, needsActivation: Boolean(r.enabled && !r.activatedAt), active: Boolean(r.enabled && r.activatedAt && supported) };
};
// GET /automation/catalog — الأحداث والشروط والإجراءات المسموحة لبناء القواعد
exports.automationCatalog = async (req, res) => res.json({ success: true, data: { events: rulesDef.EVENTS, actions: rulesDef.ACTIONS, recipients: rulesDef.RECIPIENT_LABELS, placeholders: rulesDef.PLACEHOLDERS } });
exports.listRules = async (req, res) => res.json({ success: true, data: (await AutomationRule.find().sort('-updatedAt').lean()).map(ruleView) });
// POST /automation/rules { name, event, action, conditions?, config? } — تُنشأ متوقفة دائمًا
exports.createRule = async (req, res) => {
  const b = object(req.body);
  const name = typeof b.name === 'string' ? b.name.trim().slice(0, 120) : '';
  if (!name) throw new AppError('اكتب اسم القاعدة', 400);
  const { conditions, config } = rulesDef.validateRule({ event: b.event, action: b.action, conditions: b.conditions, config: b.config });
  const item = await AutomationRule.create({ name, event: b.event, action: b.action, conditions, config, enabled: false, createdBy: userId(req) });
  await audit.record(req.user, { action: 'automation.rule_create', entity: { type: 'automation_rule', id: item._id, label: item.name }, summary: `إنشاء قاعدة أتمتة ${item.name} (متوقفة)` });
  res.status(201).json({ success: true, data: ruleView(item.toObject()) });
};
// PATCH /automation/rules/:id { name?, event?, action?, conditions?, config?, enabled? }
// التفعيل يتحقق من القاعدة ويسجل activatedAt (القواعد القديمة لا تُنفذ قبل ذلك). تعديل قاعدة مفعلة يُعاد التحقق منه.
exports.updateRule = async (req, res) => {
  const rule = await AutomationRule.findById(assertObjectId(req.params.id, 'القاعدة غير موجودة'));
  if (!rule) throw new AppError('القاعدة غير موجودة', 404);
  const before = rule.toObject();
  const b = object(req.body);
  if (b.name !== undefined) { const name = typeof b.name === 'string' ? b.name.trim().slice(0, 120) : ''; if (!name) throw new AppError('اكتب اسم القاعدة', 400); rule.name = name; }
  const definitionChanged = ['event', 'action', 'conditions', 'config'].some((k) => b[k] !== undefined);
  if (definitionChanged) {
    const next = { event: b.event ?? rule.event, action: b.action ?? rule.action, conditions: b.conditions ?? rule.conditions, config: b.config ?? rule.config };
    const valid = rulesDef.validateRule(next);
    Object.assign(rule, { event: next.event, action: next.action, conditions: valid.conditions, config: valid.config });
    rule.markModified('conditions'); rule.markModified('config');
  }
  if (b.enabled === true) {
    const valid = rulesDef.validateRule(rule.toObject());
    rule.conditions = valid.conditions; rule.config = valid.config;
    rule.enabled = true; rule.activatedAt = new Date(); rule.activatedBy = userId(req);
  } else if (b.enabled === false) { rule.enabled = false; rule.activatedAt = undefined; rule.activatedBy = undefined; }
  await rule.save();
  await audit.record(req.user, { action: b.enabled === true ? 'automation.rule_activate' : b.enabled === false ? 'automation.rule_deactivate' : 'automation.rule', entity: { type: 'automation_rule', id: rule._id, label: rule.name }, summary: `${b.enabled === true ? 'تفعيل' : b.enabled === false ? 'إيقاف' : 'تعديل'} قاعدة الأتمتة ${rule.name}`, changes: audit.diff(before, rule.toObject(), ['name', 'enabled', 'event', 'action', 'conditions', 'config']) });
  res.json({ success: true, data: ruleView(rule.toObject()) });
};
// GET /automation/runs?rule=&status=&page=&limit= — سجل التنفيذ
exports.listRunsPaged = async (req, res) => {
  const filter = {};
  if (typeof req.query.rule === 'string' && req.query.rule) filter.rule = assertObjectId(req.query.rule, 'القاعدة غير صحيحة');
  if (['pending', 'running', 'succeeded', 'failed'].includes(req.query.status)) filter.status = req.query.status;
  const result = await paginate(AutomationRun, filter, pageParams(req.query), { buildQuery: (q) => q.select('-payload').populate('rule', 'name action event') });
  res.json({ success: true, data: result.data, pagination: result.pagination });
};
// POST /automation/runs/:id/retry — إعادة يدوية لتنفيذ فاشل (حتى بعد استنفاد المحاولات)
exports.retryRun = async (req, res) => {
  const run = await AutomationRun.findById(assertObjectId(req.params.id, 'التنفيذ غير موجود')).lean();
  if (!run) throw new AppError('التنفيذ غير موجود', 404);
  if (run.status !== 'failed') throw new AppError('يمكن إعادة التنفيذات الفاشلة فقط', 409);
  const out = await engine.execute(run._id, { force: true });
  await audit.record(req.user, { action: 'automation.run_retry', entity: { type: 'automation_run', id: run._id }, summary: 'إعادة تنفيذ قاعدة أتمتة يدويًا' });
  res.json({ success: true, data: out });
};
// POST /automation/rules/:id/simulate — محاكاة على أحدث حدث مناسب دون أي تنفيذ أو إشعار
exports.simulateRule = async (req, res) => {
  const rule = await AutomationRule.findById(assertObjectId(req.params.id, 'القاعدة غير موجودة')).lean();
  if (!rule) throw new AppError('القاعدة غير موجودة', 404);
  const { conditions, config } = rulesDef.validateRule(rule);
  const HalaqaReport = require('../models/halaqaReportModel');
  const { today, addDays } = require('../utils/dates');
  let payload = null;
  if (['session.completed', 'attendance.recorded', 'report.correction_requested', 'report.corrected'].includes(rule.event)) {
    const filter = { status: 'completed', ...(conditions.halaqas?.length ? { halaqa: { $in: conditions.halaqas } } : {}) };
    const s = await HalaqaReport.findOne(filter).sort('-completedAt').select('_id halaqa').lean();
    if (s) payload = { session: s._id, halaqa: s.halaqa };
  } else if (rule.event === 'schedule.weekly') payload = { period: { from: addDays(today(), -7), to: addDays(today(), -1) } };
  else if (rule.event === 'schedule.monthly') { const last = addDays(`${today().slice(0, 8)}01`, -1); payload = { period: { from: `${last.slice(0, 8)}01`, to: last } }; }
  if (!payload) return res.json({ success: true, data: { available: false, message: 'لا يوجد حدث سابق مناسب للمحاكاة؛ ستُنفذ القاعدة عند وقوع الحدث.' } });
  const { runAction } = require('../utils/automationActions');
  const result = await runAction({ rule: { ...rule, conditions, config }, event: rule.event, payload, run: { _id: 'simulation' }, dryRun: true });
  res.json({ success: true, data: { available: true, payload, result } });
};
exports.listRuns = async (req, res) => res.json({ success: true, data: await AutomationRun.find({ status: { $in: ['pending','failed'] } }).populate('rule','name action').sort('-updatedAt').limit(200).lean() });
