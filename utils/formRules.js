// قواعد تعبئة النماذج (Phase 07a): من يحق له التعبئة، نطاق موضوع التقييم، والتحقق من الإجابات مقابل الإصدار المنشور.
const AppError = require('./appError');
const { assertObjectId } = require('./validation');
const Halaqa = require('../models/halaqaModel');
const HalaqaReport = require('../models/halaqaReportModel');
const Program = require('../models/programModel');
const User = require('../models/userModel');

// المعلم: معايير قبل الحلقة والتقييم الذاتي. المشرف: التقييم الإشرافي. العام: حسب الفئة المستهدفة. الإدارة: الكل.
// الطالب وولي الأمر: لا يعبئون نماذج تقييم المعلمين.
function canRespond(form, role) {
  if (role === 'admin') return true;
  if (form.purpose === 'supervision') return role === 'supervisor';
  if (form.purpose === 'pre_session' || form.purpose === 'post_session') return role === 'teacher';
  return ['teacher', 'supervisor'].includes(role) && (form.audience || []).includes(role);
}

const SUBJECT_KINDS = ['user', 'halaqa', 'session', 'program'];

// يرفض أي موضوع خارج نطاق المستخدم: المعلم نفسه وحلقاته، المشرف معلمو وحلقات إشرافه، الإدارة أي كيان موجود.
async function checkSubject(input, user) {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== 'object' || Array.isArray(input) || !SUBJECT_KINDS.includes(input.kind)) throw new AppError('موضوع التقييم غير صحيح', 400);
  const id = assertObjectId(String(input.id || ''), 'موضوع التقييم غير صحيح');
  const admin = user.role === 'admin';
  const halaqaScope = user.role === 'teacher' ? { teacher: user._id } : user.role === 'supervisor' ? { supervisor: user._id } : {};
  let ok;
  if (input.kind === 'user') {
    if (admin) ok = await User.exists({ _id: id });
    else if (user.role === 'teacher') ok = String(id) === String(user._id);
    else ok = await Halaqa.exists({ teacher: id, supervisor: user._id });
  } else if (input.kind === 'halaqa') {
    ok = await Halaqa.exists({ _id: id, ...halaqaScope });
  } else if (input.kind === 'session') {
    const session = await HalaqaReport.findById(id).select('halaqa').lean();
    ok = session && (admin || await Halaqa.exists({ _id: session.halaqa, ...halaqaScope }));
  } else {
    const field = user.role === 'teacher' ? 'teachers' : 'supervisors';
    ok = admin ? await Program.exists({ _id: id }) : await Program.exists({ _id: id, $or: [{ [field]: user._id }, { 'contextualMembers.user': user._id }] });
  }
  if (!ok) throw new AppError('موضوع التقييم ليس ضمن صلاحياتك', 403);
  return { kind: input.kind, id };
}

const MAX_TEXT = 2000;
// كل مفتاح يجب أن يكون سؤالًا في الإصدار الحالي، بلا تكرار، وبقيمة من نوع السؤال وضمن حدوده.
function checkAnswers(sections, input) {
  if (input !== undefined && !Array.isArray(input)) throw new AppError('الإجابات غير صحيحة', 400);
  const answers = input || [];
  if (answers.length > 500) throw new AppError('عدد الإجابات أكبر من المسموح', 400);
  const fields = new Map(sections.flatMap((s) => s.fields || []).map((f) => [f.key, f]));
  const seen = new Set();
  const clean = answers.map((a) => {
    if (!a || typeof a !== 'object' || typeof a.key !== 'string') throw new AppError('إجابة غير صحيحة', 400);
    const field = fields.get(a.key);
    if (!field) throw new AppError('الإجابة لسؤال غير موجود في النموذج', 400);
    if (seen.has(a.key)) throw new AppError(`إجابة مكررة: ${field.label}`, 400);
    seen.add(a.key);
    if (a.na === true) {
      if (!field.allowNA) throw new AppError(`«لا ينطبق» غير مسموح في: ${field.label}`, 400);
      return { key: a.key, na: true };
    }
    const v = a.value;
    const bad = () => new AppError(`قيمة غير صحيحة في: ${field.label}`, 400);
    switch (field.type) {
      case 'boolean': if (typeof v !== 'boolean') throw bad(); break;
      case 'text': if (typeof v !== 'string' || v.length > MAX_TEXT) throw bad(); break;
      case 'number':
      case 'rating': {
        const min = Number.isFinite(field.min) ? field.min : (field.type === 'rating' ? 1 : -Infinity);
        const max = Number.isFinite(field.max) ? field.max : (field.type === 'rating' ? 5 : Infinity);
        if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad();
        if (field.type === 'rating' && !Number.isInteger(v)) throw bad();
        break;
      }
      case 'choice': if (typeof v !== 'string' || !(field.options || []).includes(v)) throw bad(); break;
      case 'checklist':
        if (!Array.isArray(v) || new Set(v).size !== v.length || v.some((x) => !(field.options || []).includes(x))) throw bad();
        break;
      default: throw bad();
    }
    return { key: a.key, value: v };
  });
  for (const f of fields.values()) {
    if (f.required && !seen.has(f.key)) throw new AppError(`الحقل مطلوب: ${f.label}`, 400);
  }
  return clean;
}

module.exports = { canRespond, checkSubject, checkAnswers };
