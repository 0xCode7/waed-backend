const { FormTemplate, FormResponse, ListeningAssignment, SupervisionVisit, AutomationRule, AutomationRun } = require('../models/educationalExpansionModel');
const Student = require('../models/studentModel');
const AppError = require('../utils/appError');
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
exports.updateForm = async (req, res) => { const item = await FormTemplate.findById(req.params.id); if (!item) throw new AppError('النموذج غير موجود', 404); const b = object(req.body); if (b.sections) { item.currentVersion += 1; item.versions.push({ version: item.currentVersion, sections: b.sections }); } ['name','purpose','status','mandatory'].forEach((k) => { if (b[k] !== undefined) item[k] = b[k]; }); await item.save(); res.json({ success: true, data: item }); };
exports.submitForm = async (req, res) => { const template = await FormTemplate.findOne({ _id: req.params.id, status: 'published' }); if (!template) throw new AppError('النموذج غير منشور', 400); const version = template.versions.find((x) => x.version === template.currentVersion); const answers = Array.isArray(req.body.answers) ? req.body.answers : []; const map = new Map(answers.map((x) => [x.key, x])); for (const s of version.sections) for (const f of s.fields) if (f.required && !map.has(f.key)) throw new AppError(`الحقل مطلوب: ${f.label}`, 400); const item = await FormResponse.create({ template, version: template.currentVersion, respondent: userId(req), subject: req.body.subject, answers }); res.status(201).json({ success: true, data: item }); };

exports.listVisits = async (req, res) => res.json({ success: true, data: await SupervisionVisit.find(req.user.role === 'supervisor' ? { supervisor: userId(req) } : {}).sort('-createdAt').limit(200).lean() });
exports.createVisit = async (req, res) => { const item = await SupervisionVisit.create({ ...object(req.body), supervisor: userId(req) }); res.status(201).json({ success: true, data: item }); };
exports.listRules = async (req, res) => res.json({ success: true, data: await AutomationRule.find().sort('-updatedAt').lean() });
exports.createRule = async (req, res) => { const item = await AutomationRule.create({ ...object(req.body), enabled: false, createdBy: userId(req) }); res.status(201).json({ success: true, data: item }); };
exports.updateRule = async (req, res) => { const item = await AutomationRule.findByIdAndUpdate(req.params.id, { $set: object(req.body) }, { new: true, runValidators: true }); if (!item) throw new AppError('القاعدة غير موجودة', 404); res.json({ success: true, data: item }); };
exports.listRuns = async (req, res) => res.json({ success: true, data: await AutomationRun.find({ status: { $in: ['pending','failed'] } }).populate('rule','name action').sort('-updatedAt').limit(200).lean() });
