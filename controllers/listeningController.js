// واجبات الاستماع (Phase 07a): نطاق صلاحيات موحد على كل المسارات، حقول مسموحة فقط، وتقدم غير قابل للتكرار أو التزوير.
// النطاق: الإدارة الكل · المعلم/المشرف حلقاتهم الحالية · الطالب واجباته · ولي الأمر واجبات أبنائه.
// التقدم يسجله الطالب أو ولي الأمر فقط (الاستماع الفعلي)؛ الموظفون يديرون الواجب ولا يسجلون استماعًا.
const { ListeningAssignment } = require('../models/educationalExpansionModel');
const Student = require('../models/studentModel');
const Halaqa = require('../models/halaqaModel');
const AppError = require('../utils/appError');
const { assertObjectId } = require('../utils/validation');
const { scopedHalaqaIds } = require('../utils/scope');
const { ayahCount, surahName } = require('../utils/quran');
const { notify } = require('../utils/notify');
const { pageParams, paginate } = require('../utils/paginate');

const EDITION = /^ar\.[a-z0-9._-]+$/i;
// أقل زمن مقبول لاكتمال دورة: ثانية لكل آية (محافظ جدًا حتى مع سرعة 1.5× وأقصر الآيات) — يمنع تسجيل اكتمال فوري
const MIN_MS_PER_AYAH = 1000;
const MAX_STUDENTS = 300;
const object = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const POPULATE = [{ path: 'student', select: 'fullName' }, { path: 'halaqa', select: 'name' }, { path: 'assignedBy', select: 'name' }];
const STAFF = ['admin', 'teacher', 'supervisor'];

async function scopeFilter(user) {
  if (user.role === 'admin') return {};
  if (user.role === 'teacher' || user.role === 'supervisor') return { halaqa: { $in: await scopedHalaqaIds(user) } };
  if (user.role === 'student') return { student: { $in: await Student.find({ userAccount: user._id }).distinct('_id') } };
  if (user.role === 'parent') return { student: { $in: await Student.find({ parent: user._id }).distinct('_id') } };
  throw new AppError('ليس لديك صلاحية', 403);
}

const STATUS = {
  active: { cancelledAt: { $exists: false }, completedAt: { $exists: false } },
  completed: { completedAt: { $exists: true } },
  cancelled: { cancelledAt: { $exists: true } },
};
const stateOf = (x, now = Date.now()) => {
  if (x.cancelledAt) return 'cancelled';
  if (x.completedAt) return 'completed';
  if (x.dueAt && new Date(x.dueAt).getTime() < now) return 'overdue';
  if (x.completedRepeats > 0 || x.currentAyah) return 'in_progress';
  return 'not_started';
};
const view = (x) => ({ ...x, state: stateOf(x), roundStartedAt: undefined, idempotencyKey: undefined });

const int = (v, label, min, max) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new AppError(`${label} غير صحيح`, 400);
  return n;
};

// GET /education-v2/listening?status=&student=&halaqa=&page=&limit=
exports.listListening = async (req, res) => {
  const filter = { ...(await scopeFilter(req.user)), ...(STATUS[req.query.status] || {}) };
  // فلاتر إضافية داخل النطاق فقط (لا توسّعه)
  if (typeof req.query.student === 'string' && req.query.student) filter.student = filter.student ? { $in: filter.student.$in.filter((id) => String(id) === req.query.student) } : assertObjectId(req.query.student, 'الطالب غير صحيح');
  if (typeof req.query.halaqa === 'string' && req.query.halaqa) {
    const id = assertObjectId(req.query.halaqa, 'الحلقة غير صحيحة');
    filter.halaqa = filter.halaqa ? { $in: filter.halaqa.$in.filter((x) => String(x) === String(id)) } : id;
  }
  const result = await paginate(ListeningAssignment, filter, pageParams(req.query), { buildQuery: (q) => q.populate(POPULATE) });
  res.json({ success: true, data: result.data.map(view), pagination: result.pagination });
};

// GET /education-v2/listening/:id
exports.getListening = async (req, res) => {
  const item = await ListeningAssignment.findOne({ _id: assertObjectId(req.params.id, 'الواجب غير موجود'), ...(await scopeFilter(req.user)) }).populate(POPULATE).lean();
  if (!item) throw new AppError('الواجب غير موجود أو ليس ضمن صلاحياتك', 404);
  res.json({ success: true, data: view(item) });
};

// POST /education-v2/listening { students?: [id] | halaqa?: id, reciter, reciterName?, style?, surah, fromAyah, toAyah, repeats?, dueAt?, idempotencyKey? }
exports.createListening = async (req, res) => {
  const b = object(req.body);
  if (!EDITION.test(String(b.reciter || ''))) throw new AppError('اختر القارئ', 400);
  const surah = int(b.surah, 'رقم السورة', 1, 114);
  const count = ayahCount(surah);
  const fromAyah = int(b.fromAyah, 'آية البداية', 1, count);
  const toAyah = int(b.toAyah ?? fromAyah, 'آية النهاية', fromAyah, count);
  const repeats = int(b.repeats ?? 1, 'عدد التكرار', 1, 100);
  let dueAt;
  if (b.dueAt) {
    dueAt = new Date(b.dueAt);
    if (Number.isNaN(dueAt.getTime())) throw new AppError('موعد الواجب غير صحيح', 400);
    if (dueAt.getTime() < Date.now() - 24 * 3600 * 1000) throw new AppError('موعد الواجب في الماضي', 400);
  }
  const allowed = req.user.role === 'admin' ? null : (await scopedHalaqaIds(req.user)).map(String);

  // المستهدفون: طلاب محددون أو كل طلاب حلقة نشطين — والحلقة تُشتق دائمًا من الطالب نفسه
  let students;
  if (Array.isArray(b.students) && b.students.length) {
    const ids = [...new Set(b.students.map((id) => assertObjectId(String(id), 'الطالب غير صحيح')))];
    if (ids.length > MAX_STUDENTS) throw new AppError('عدد الطلاب أكبر من المسموح', 400);
    students = await Student.find({ _id: { $in: ids }, active: true }).select('fullName halaqa parent userAccount').lean();
    if (students.length !== ids.length) throw new AppError('أحد الطلاب غير موجود أو غير نشط', 400);
  } else if (b.student) {
    const student = await Student.findOne({ _id: assertObjectId(String(b.student), 'الطالب غير صحيح'), active: true }).select('fullName halaqa parent userAccount').lean();
    if (!student) throw new AppError('الطالب غير موجود أو غير نشط', 400);
    students = [student];
  } else if (b.halaqa) {
    const halaqa = assertObjectId(String(b.halaqa), 'الحلقة غير صحيحة');
    if (allowed && !allowed.includes(String(halaqa))) throw new AppError('الحلقة ليست ضمن صلاحياتك', 403);
    if (!(await Halaqa.exists({ _id: halaqa }))) throw new AppError('الحلقة غير موجودة', 404);
    students = await Student.find({ halaqa, active: true }).select('fullName halaqa parent userAccount').limit(MAX_STUDENTS).lean();
    if (!students.length) throw new AppError('لا يوجد طلاب نشطون في الحلقة', 400);
  } else throw new AppError('اختر طالبًا أو حلقة', 400);
  if (students.some((s) => !s.halaqa)) throw new AppError('أحد الطلاب غير مسجل في حلقة', 400);
  if (allowed && students.some((s) => !allowed.includes(String(s.halaqa)))) throw new AppError('أحد الطلاب ليس ضمن حلقاتك', 403);

  const fields = {
    reciter: String(b.reciter), reciterName: typeof b.reciterName === 'string' ? b.reciterName.trim().slice(0, 80) : undefined,
    style: b.style === 'muallim' ? 'muallim' : 'murattal', surah, fromAyah, toAyah, repeats, dueAt,
  };
  const key = typeof b.idempotencyKey === 'string' && b.idempotencyKey.trim() ? b.idempotencyKey.trim().slice(0, 120) : null;
  const rows = []; const fresh = [];
  for (const s of students) {
    const idempotencyKey = key ? `${key}:${s._id}` : undefined;
    let item = idempotencyKey ? await ListeningAssignment.findOne({ idempotencyKey }) : null;
    if (!item) {
      try {
        item = await ListeningAssignment.create({ ...fields, student: s._id, halaqa: s.halaqa, assignedBy: req.user._id, idempotencyKey });
        fresh.push({ item, s });
      } catch (error) {
        if (error.code !== 11000) throw error;
        item = await ListeningAssignment.findOne({ idempotencyKey });
      }
    }
    rows.push(item);
  }
  const range = `سورة ${surahName(surah)} من الآية ${fromAyah} إلى ${toAyah}${repeats > 1 ? ` · ${repeats} مرات` : ''}`;
  await notify(fresh.flatMap(({ item, s }) => [
    s.userAccount && { user: s.userAccount, type: 'listening', key: `listening:new:${item._id}:student`, title: 'واجب استماع جديد', body: range, link: '/dashboard/listening' },
    s.parent && { user: s.parent, type: 'listening', key: `listening:new:${item._id}:parent`, title: `واجب استماع جديد لـ ${s.fullName}`, body: range, link: `/dashboard/children/${s._id}` },
  ].filter(Boolean)));
  res.status(201).json({ success: true, data: rows });
};

// PATCH /education-v2/listening/:id { dueAt?, cancel? } — إدارة الواجب ضمن النطاق (الموظفون)
exports.updateListening = async (req, res) => {
  const item = await ListeningAssignment.findOne({ _id: assertObjectId(req.params.id, 'الواجب غير موجود'), ...(await scopeFilter(req.user)) });
  if (!item) throw new AppError('الواجب غير موجود أو ليس ضمن صلاحياتك', 404);
  const b = object(req.body);
  if (item.completedAt) throw new AppError('الواجب مكتمل ولا يمكن تعديله', 409);
  if (b.dueAt !== undefined) {
    if (b.dueAt === null || b.dueAt === '') item.dueAt = undefined;
    else { const d = new Date(b.dueAt); if (Number.isNaN(d.getTime())) throw new AppError('موعد الواجب غير صحيح', 400); item.dueAt = d; }
  }
  if (b.cancel === true && !item.cancelledAt) { item.cancelledAt = new Date(); item.cancelledBy = req.user._id; }
  if (b.cancel === false && item.cancelledAt) { item.cancelledAt = undefined; item.cancelledBy = undefined; }
  await item.save();
  res.json({ success: true, data: view((await ListeningAssignment.findById(item._id).populate(POPULATE).lean())) });
};

// PATCH /education-v2/listening/:id/progress { round, currentAyah?, currentTime?, repeatCompleted? } — الطالب أو ولي الأمر فقط
// - round = رقم الدورة التي يستمع إليها العميل (completedRepeats + 1). التكرار أو الترتيب الخاطئ لا يضيف شيئًا.
// - الاكتمال يُقبل فقط بعد مرور حد أدنى من الزمن منذ بداية الدورة كما سجلها الخادم.
exports.progressListening = async (req, res) => {
  if (STAFF.includes(req.user.role)) throw new AppError('يسجل التقدم الطالب أو ولي الأمر أثناء الاستماع', 403);
  const id = assertObjectId(req.params.id, 'الواجب غير موجود');
  const item = await ListeningAssignment.findOne({ _id: id, ...(await scopeFilter(req.user)) });
  if (!item) throw new AppError('الواجب غير موجود أو ليس ضمن صلاحياتك', 404);
  if (item.cancelledAt) throw new AppError('أُلغي هذا الواجب', 409);
  const b = object(req.body);
  const now = new Date();
  if (item.completedAt) return res.json({ success: true, counted: false, data: view(item.toObject()) });

  const set = { lastProgressAt: now };
  if (Number.isInteger(b.currentAyah) && b.currentAyah >= item.fromAyah && b.currentAyah <= item.toAyah) set.currentAyah = b.currentAyah;
  if (Number.isFinite(b.currentTime) && b.currentTime >= 0 && b.currentTime <= 3600) set.currentTime = b.currentTime;
  // بداية الدورة يحددها الخادم عند أول تقدم فيها
  await ListeningAssignment.updateOne({ _id: id }, { $set: set });
  await ListeningAssignment.updateOne({ _id: id, roundStartedAt: { $exists: false } }, { $set: { roundStartedAt: now } });

  let counted = false;
  if (b.repeatCompleted === true) {
    const round = Number(b.round);
    const fresh = await ListeningAssignment.findById(id).lean();
    const minMs = (item.toAyah - item.fromAyah + 1) * MIN_MS_PER_AYAH;
    if (round === fresh.completedRepeats + 1 && fresh.roundStartedAt && now - new Date(fresh.roundStartedAt) >= minMs) {
      // تحديث ذري مشروط بالعدد الحالي: الطلبات المتكررة أو المتزامنة لنفس الدورة لا تُحتسب مرتين
      const updated = await ListeningAssignment.findOneAndUpdate(
        { _id: id, completedRepeats: round - 1, completedAt: { $exists: false }, cancelledAt: { $exists: false } },
        { $inc: { completedRepeats: 1 }, $unset: { roundStartedAt: 1 }, $set: { currentAyah: item.fromAyah, currentTime: 0 } },
        { returnDocument: 'after' },
      );
      if (updated) {
        counted = true;
        if (updated.completedRepeats >= updated.repeats) {
          const done = await ListeningAssignment.findOneAndUpdate({ _id: id, completedAt: { $exists: false } }, { $set: { completedAt: now } }, { returnDocument: 'after' });
          if (done) {
            const student = await Student.findById(done.student).select('fullName parent').lean();
            await notify([
              { user: done.assignedBy, type: 'listening', key: `listening:done:${done._id}:teacher`, title: `أكمل ${student?.fullName || 'الطالب'} واجب الاستماع`, body: `سورة ${surahName(done.surah)} من الآية ${done.fromAyah} إلى ${done.toAyah}`, link: '/dashboard/education?tab=listening' },
              student?.parent && String(student.parent) !== String(req.user._id) && { user: student.parent, type: 'listening', key: `listening:done:${done._id}:parent`, title: `أكمل ${student.fullName} واجب الاستماع`, body: `سورة ${surahName(done.surah)}`, link: `/dashboard/children/${done.student}` },
            ].filter(Boolean));
          }
        }
      }
    }
  }
  const out = await ListeningAssignment.findById(id).populate(POPULATE).lean();
  res.json({ success: true, counted, data: view(out) });
};

module.exports.MIN_MS_PER_AYAH = MIN_MS_PER_AYAH;
