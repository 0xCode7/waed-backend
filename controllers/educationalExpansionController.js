const { FormTemplate, FormResponse, ListeningAssignment, SupervisionVisit, AutomationRule, AutomationRun } = require('../models/educationalExpansionModel');
const Student = require('../models/studentModel');
const Halaqa = require('../models/halaqaModel');
const AppError = require('../utils/appError');
const audit = require('../utils/audit');
const { assertObjectId } = require('../utils/validation');
const { scoreAnswers } = require('../utils/formScoring');
const object = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
const userId = (req) => req.user._id;

exports.audioCatalog = async (req, res) => {
  const response = await fetch('https://api.alquran.cloud/v1/edition/format/audio');
  if (!response.ok) throw new AppError('تعذر تحميل قائمة القراء', 502);
  const body = await response.json();
  const q = String(req.query.q || '').toLowerCase();
  const data = (body.data || []).filter((x) => x.language === 'ar' && x.type === 'versebyverse').filter((x) => !q || `${x.name} ${x.englishName} ${x.identifier}`.toLowerCase().includes(q)).map((x) => ({ id: x.identifier, name: x.name, englishName: x.englishName, style: /teacher|muallim/i.test(`${x.name} ${x.englishName}`) ? 'muallim' : 'murattal', riwayah: 'hafs' }));
  res.set('Cache-Control', 'private, max-age=300').json({ success: true, data });
};
exports.audioTrack = async (req, res) => {
  const edition = String(req.query.edition || ''); const ayah = Number(req.query.ayah);
  if (!/^ar\.[a-z0-9._-]+$/i.test(edition) || !Number.isInteger(ayah) || ayah < 1 || ayah > 6236) throw new AppError('بيانات المقطع غير صحيحة', 400);
  res.json({ success: true, data: { provider: 'alquran-cloud', url: `https://cdn.islamic.network/quran/audio/128/${edition}/${ayah}.mp3`, edition, ayah } });
};

const visibleStudentIds = async (req) => {
  if (req.user.role === 'student') return (await Student.find({ userAccount: userId(req) }).distinct('_id'));
  if (req.user.role === 'parent') return (await Student.find({ parent: userId(req) }).distinct('_id'));
  return null;
};
exports.listListening = async (req, res) => { const ids = await visibleStudentIds(req); const filter = ids ? { student: { $in: ids } } : {}; res.json({ success: true, data: await ListeningAssignment.find(filter).sort('-createdAt').limit(200).lean() }); };
exports.createListening = async (req, res) => { const b = object(req.body); const students = Array.isArray(b.students) ? b.students : [b.student].filter(Boolean); if (!students.length) throw new AppError('اختر طالبًا واحدًا على الأقل', 400); const rows = []; for (const id of students) { const student = await Student.findById(id).select('halaqa'); if (!student) continue; const idempotencyKey = b.idempotencyKey ? `${b.idempotencyKey}:${id}` : undefined; let item = idempotencyKey ? await ListeningAssignment.findOne({ idempotencyKey }) : null; if (!item) item = await ListeningAssignment.create({ ...b, student: id, halaqa: b.halaqa || student.halaqa, assignedBy: userId(req), idempotencyKey }); rows.push(item); } res.status(201).json({ success: true, data: rows }); };
exports.progressListening = async (req, res) => { const item = await ListeningAssignment.findById(req.params.id); if (!item) throw new AppError('الواجب غير موجود', 404); const ids = await visibleStudentIds(req); if (ids && !ids.some((id) => String(id) === String(item.student))) throw new AppError('غير مسموح', 403); const b = object(req.body); if (Number.isFinite(b.currentTime)) item.currentTime = Math.max(0, b.currentTime); if (Number.isInteger(b.currentAyah) && b.currentAyah >= item.fromAyah && b.currentAyah <= item.toAyah) item.currentAyah = b.currentAyah; if (b.repeatCompleted === true && item.completedRepeats < item.repeats) item.completedRepeats += 1; if (item.completedRepeats >= item.repeats && !item.completedAt) item.completedAt = new Date(); await item.save(); res.json({ success: true, data: item }); };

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
exports.submitForm = async (req, res) => { const template = await FormTemplate.findOne({ _id: req.params.id, status: 'published' }); if (!template) throw new AppError('النموذج غير منشور', 400); const version = template.versions.find((x) => x.version === template.currentVersion); const answers = Array.isArray(req.body.answers) ? req.body.answers : []; const map = new Map(answers.map((x) => [x.key, x])); for (const s of version.sections) for (const f of s.fields) if (f.required && !map.has(f.key)) throw new AppError(`الحقل مطلوب: ${f.label}`, 400); const subject = parseSubject(req.body.subject); const item = await FormResponse.create({ template, version: template.currentVersion, respondent: userId(req), subject, answers, score: scoreAnswers(version.sections, answers) }); res.status(201).json({ success: true, data: item }); };

// ===== سجل التقييمات =====
const SUBJECT_KINDS = ['user', 'halaqa', 'session', 'program'];
function parseSubject(input) {
  if (input === undefined || input === null) return undefined;
  const s = object(input);
  if (!SUBJECT_KINDS.includes(s.kind)) throw new AppError('موضوع التقييم غير صحيح', 400);
  return { kind: s.kind, id: assertObjectId(String(s.id || ''), 'موضوع التقييم غير صحيح') };
}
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
  const rows = await FormResponse.find(filter).select('-answers').populate('template', 'name purpose').populate('respondent', 'name role').sort('-createdAt').limit(200).lean();
  const names = await subjectNames(rows);
  res.json({ success: true, data: rows.map((r) => responseRow(r, names)) });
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
  const rows = await SupervisionVisit.find(visitScope(req)).populate(VISIT_POPULATE).sort('-createdAt').limit(200).lean();
  res.json({ success: true, data: rows.map((v) => visitView(v, req)) });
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
  if (req.user.role !== 'teacher') {
    await audit.record(req.user, { action: 'supervision.improvement', entity: { type: 'supervision_visit', id: visit._id, label: action.action }, summary: `تحديث إجراء في خطة تحسين: ${action.action}`, changes: audit.diff(before, { status: action.status, action: action.action, dueAt: action.dueAt }, ['status', 'action', 'dueAt']) });
  }
  const fresh = await SupervisionVisit.findById(visit._id).populate(VISIT_POPULATE).lean();
  res.json({ success: true, data: visitView(fresh, req) });
};
exports.listRules = async (req, res) => res.json({ success: true, data: await AutomationRule.find().sort('-updatedAt').lean() });
exports.createRule = async (req, res) => { const item = await AutomationRule.create({ ...object(req.body), enabled: false, createdBy: userId(req) }); res.status(201).json({ success: true, data: item }); };
exports.updateRule = async (req, res) => {
  const before = await AutomationRule.findById(req.params.id).lean(); if (!before) throw new AppError('القاعدة غير موجودة', 404);
  const b = object(req.body); const set = Object.fromEntries(['name', 'enabled', 'event', 'action', 'config'].filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
  const item = await AutomationRule.findByIdAndUpdate(req.params.id, { $set: set }, { new: true, runValidators: true });
  await audit.record(req.user, { action: 'automation.rule', entity: { type: 'automation_rule', id: item._id, label: item.name }, summary: `تعديل قاعدة الأتمتة ${item.name}`, changes: audit.diff(before, item.toObject(), ['name', 'enabled', 'event', 'action']) });
  res.json({ success: true, data: item });
};
exports.listRuns = async (req, res) => res.json({ success: true, data: await AutomationRun.find({ status: { $in: ['pending','failed'] } }).populate('rule','name action').sort('-updatedAt').limit(200).lean() });
