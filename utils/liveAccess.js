// صلاحيات WAED Live — مصدر واحد للرؤية والدخول والإدارة والإنشاء، ويُطبق على الخادم فقط.
// المبادئ: لا غرف عامة؛ الطالب يرى غرف حلقته أو ما دُعي إليه؛ ولي الأمر يرافق ابنه المدعو فقط (إن سمحت الغرفة)؛
// اجتماعات الطاقم لا يدخلها طالب أو ولي أمر أبدًا؛ المعلم/المشرف ضمن حلقاته فقط.
const Halaqa = require('../models/halaqaModel');
const Student = require('../models/studentModel');
const { scopedHalaqaIds } = require('./scope');
const Enrollment = require('../models/enrollmentModel');
const { enrolledStudentIds } = require('./enrollment');

const STAFF = ['admin', 'teacher', 'supervisor'];
const idStr = (x) => String(x?._id || x || '');
const has = (list, id) => (list || []).some((x) => idStr(x) === idStr(id));
const FAMILY_TYPES = ['halaqa', 'recitation_individual', 'recitation_group'];

// حلقات كل طالب: حلقته + مجموعات البرامج الملتحق بها حاليًا
async function withHalaqas(students) {
  const rows = students.length ? await Enrollment.find({ student: { $in: students.map((s) => s._id) }, status: 'enrolled', group: { $ne: null } }).select('student group').lean() : [];
  return students.map((s) => ({ ...s, halaqas: [s.halaqa, ...rows.filter((r) => idStr(r.student) === idStr(s._id)).map((r) => r.group)].filter(Boolean) }));
}

// معلومات المستخدم التي تحتاجها قرارات الوصول (تُحسب مرة لكل طلب)
async function profileOf(user) {
  const role = user.role;
  if (role === 'admin') return { role, all: true };
  if (role === 'teacher' || role === 'supervisor') return { role, halaqas: ((await scopedHalaqaIds(user)) || []).map(String) };
  if (role === 'student') {
    const students = await Student.find({ userAccount: user._id, active: true }).select('_id halaqa fullName').lean();
    return { role, students: await withHalaqas(students) };
  }
  if (role === 'parent') {
    const students = await Student.find({ parent: user._id, active: true }).select('_id halaqa fullName').lean();
    return { role, students: await withHalaqas(students) };
  }
  return { role };
}

// علاقة المستخدم بالاجتماع: view/join/moderator/label/students
function relation(user, meeting, profile) {
  const uid = idStr(user);
  const out = { view: false, join: false, moderator: false, host: false, label: '', students: [] };
  const removed = (meeting.state?.removed || []).some((r) => idStr(r.user) === uid);
  const halaqa = idStr(meeting.halaqa);
  const invited = has(meeting.invitedUsers, uid);
  if (profile.all) Object.assign(out, { view: true, join: true, moderator: true, label: 'الإدارة' });
  if (idStr(meeting.host) === uid || has(meeting.cohosts, uid)) Object.assign(out, { view: true, join: true, moderator: true, host: idStr(meeting.host) === uid });
  if (STAFF.includes(profile.role) && !profile.all) {
    const inScope = halaqa && profile.halaqas.includes(halaqa);
    if (meeting.type === 'staff') {
      if (invited || (meeting.audienceRoles || []).includes(profile.role)) Object.assign(out, { view: true, join: true });
    } else if (meeting.type === 'halaqa' && inScope) {
      // معلم الحلقة ومشرفها يديران غرفة الحلقة
      Object.assign(out, { view: true, join: true, moderator: true });
    } else if (meeting.type.startsWith('recitation') && inScope && profile.role === 'supervisor') {
      Object.assign(out, { view: true, join: true, moderator: true });
    } else if (invited) Object.assign(out, { view: true, join: true });
    out.label = out.label || (profile.role === 'teacher' ? 'معلم' : 'مشرف');
  }
  if (profile.role === 'student' && meeting.type !== 'staff') {
    const mine = profile.students.filter((s) => (meeting.type === 'halaqa' && halaqa && has(s.halaqas, halaqa)) || has(meeting.invitedStudents, s._id));
    if (mine.length || (meeting.type === 'temporary' && invited)) Object.assign(out, { view: true, join: true, students: mine.map((s) => s._id), label: 'طالب' });
  }
  if (profile.role === 'parent' && FAMILY_TYPES.includes(meeting.type) && meeting.settings?.allowParents === true) {
    const kids = profile.students.filter((s) => (meeting.type === 'halaqa' && halaqa && has(s.halaqas, halaqa)) || has(meeting.invitedStudents, s._id));
    if (kids.length) Object.assign(out, { view: true, join: true, students: kids.map((s) => s._id), label: `ولي أمر: ${kids.map((s) => s.fullName).join('، ')}` });
  }
  if (removed && !out.moderator) out.join = false;
  if (['ended', 'cancelled'].includes(meeting.status)) out.join = false;
  return out;
}

// فلتر قاعدة البيانات للاجتماعات المرئية (يمنع حصر الغرف خارج النطاق)
function visibleFilter(user, profile) {
  if (profile.all) return {};
  const uid = user._id;
  const mine = [{ host: uid }, { cohosts: uid }, { invitedUsers: uid }];
  if (STAFF.includes(profile.role)) {
    const halaqas = profile.halaqas;
    return { $or: [
      ...mine,
      { type: 'staff', audienceRoles: profile.role },
      { type: 'halaqa', halaqa: { $in: halaqas } },
      ...(profile.role === 'supervisor' ? [{ type: { $in: ['recitation_individual', 'recitation_group'] }, halaqa: { $in: halaqas } }] : []),
    ] };
  }
  const ids = profile.students.map((s) => s._id);
  const halaqas = profile.students.flatMap((s) => s.halaqas);
  if (profile.role === 'student') {
    return { type: { $ne: 'staff' }, $or: [{ type: 'halaqa', halaqa: { $in: halaqas } }, { invitedStudents: { $in: ids } }, { type: 'temporary', invitedUsers: uid }] };
  }
  if (profile.role === 'parent') {
    return { type: { $in: FAMILY_TYPES }, 'settings.allowParents': true, $or: [{ type: 'halaqa', halaqa: { $in: halaqas } }, { invitedStudents: { $in: ids } }] };
  }
  return { _id: null };
}

// التحقق من صلاحية الإنشاء وتنقية المدعوين حسب النطاق
async function assertCanCreate(user, profile, input) {
  const AppError = require('./appError');
  const { type } = input;
  if (!STAFF.includes(profile.role)) throw new AppError('ليس لديك صلاحية إنشاء اجتماعات', 403);
  if (type === 'staff' && !['admin', 'supervisor'].includes(profile.role)) throw new AppError('اجتماعات الطاقم للإدارة والمشرفين', 403);
  const inScope = (halaqaId) => profile.all || profile.halaqas.includes(idStr(halaqaId));
  if (input.halaqa && !inScope(input.halaqa)) throw new AppError('الحلقة ليست ضمن صلاحياتك', 403);
  if (type === 'halaqa') {
    if (!input.halaqa) throw new AppError('اختر الحلقة', 400);
    if (!(await Halaqa.exists({ _id: input.halaqa }))) throw new AppError('الحلقة غير موجودة', 404);
  }
  if (input.invitedStudents?.length) {
    if (type === 'staff') throw new AppError('لا يُدعى الطلاب لاجتماعات الطاقم', 400);
    const students = await Student.find({ _id: { $in: input.invitedStudents }, active: true }).select('halaqa').lean();
    if (students.length !== input.invitedStudents.length) throw new AppError('أحد الطلاب غير موجود أو غير نشط', 400);
    if (students.some((s) => !inScope(s.halaqa))) throw new AppError('أحد الطلاب ليس ضمن حلقاتك', 403);
    return students;
  }
  if (type.startsWith('recitation')) throw new AppError('اختر الطالب أو الطلاب', 400);
  return [];
}

// المستلمون لإشعارات الاجتماع (حسابات نشطة تملك صلاحية الدخول فعلًا)
async function recipientsOf(meeting) {
  const User = require('../models/userModel');
  const ids = new Set([...(meeting.invitedUsers || []), ...(meeting.cohosts || [])].map(idStr));
  if (meeting.type === 'staff' && meeting.audienceRoles?.length) {
    (await User.find({ role: { $in: meeting.audienceRoles }, active: true }).select('_id').lean()).forEach((u) => ids.add(idStr(u)));
  }
  if (meeting.type !== 'staff') {
    const or = [];
    if (meeting.type === 'halaqa' && meeting.halaqa) or.push({ halaqa: meeting.halaqa }, { _id: { $in: await enrolledStudentIds([meeting.halaqa]) } });
    if (meeting.invitedStudents?.length) or.push({ _id: { $in: meeting.invitedStudents } });
    if (or.length) {
      const students = await Student.find({ $or: or, active: true }).select('userAccount parent').lean();
      for (const s of students) {
        if (s.userAccount) ids.add(idStr(s.userAccount));
        if (meeting.settings?.allowParents === true && FAMILY_TYPES.includes(meeting.type) && s.parent) ids.add(idStr(s.parent));
      }
    }
    if (meeting.halaqa && meeting.type === 'halaqa') {
      const h = await Halaqa.findById(meeting.halaqa).select('teacher supervisor').lean();
      if (h?.teacher) ids.add(idStr(h.teacher));
      if (h?.supervisor) ids.add(idStr(h.supervisor));
    }
  }
  if (!meeting.autoKey) ids.delete(idStr(meeting.host)); // الموعد التلقائي لم ينشئه المعلم بنفسه، فيصله التذكير
  ids.delete('');
  return [...ids];
}

// متابعة الاجتماعات: الإدارة كلها، ومشرف الحلقة المرتبطة (إن وجد)
async function observersOf(meeting) {
  const User = require('../models/userModel');
  const ids = new Set((await User.find({ role: 'admin', active: true }).select('_id').lean()).map(idStr));
  if (meeting.halaqa) {
    const h = await Halaqa.findById(meeting.halaqa).select('supervisor').lean();
    if (h?.supervisor) ids.add(idStr(h.supervisor));
  }
  return [...ids];
}

module.exports = { recipientsOf, observersOf, FAMILY_TYPES, STAFF, profileOf, relation, visibleFilter, assertCanCreate, idStr, has };
