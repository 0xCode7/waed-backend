// العمليات الجماعية على الطلاب (الإدارة فقط): توزيع/نقل على حلقة، إلغاء الإسناد، إيقاف، إعادة تفعيل.
// preview: true ترجع النتيجة المتوقعة لكل طالب بدون أي تعديل.
// التنفيذ: تحديث ذري لكل طالب بشرط مسبق (لا transaction لأن كل سجل مستقل)، والنتيجة لكل سجل:
// done = نُفّذ، skipped = غير مؤهل (مع السبب)، conflict = تغيّر الطالب أثناء التنفيذ فلم يُعدّل.
// السجلات التعليمية لا تُلمس: الجلسات والحضور والتسميع مرتبطة بالجلسة وليس بإسناد الطالب الحالي.
const Student = require("../models/studentModel");
const Halaqa = require("../models/halaqaModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { assertObjectId } = require("../utils/validation");
const audit = require("../utils/audit");

const ACTIONS = ["assign", "unassign", "deactivate", "activate"];
const MAX_IDS = 500;

const REASONS = {
  not_found: "الطالب غير موجود",
  inactive: "الطالب متوقف — أعد تفعيله أولًا",
  already: "الطالب في هذه الحلقة بالفعل",
  no_halaqa: "الطالب غير موزع على حلقة",
  already_inactive: "الطالب متوقف بالفعل",
  already_active: "الطالب نشط بالفعل",
  conflict: "تغيّرت بيانات الطالب أثناء التنفيذ، لم يُعدّل",
};

// تقييم كل طالب: هل العملية مؤهلة؟ والشرط المسبق للتحديث الذري
function evaluate(action, student, target) {
  if (!student) return { status: "skipped", reason: "not_found" };
  const from = student.halaqa ? String(student.halaqa._id || student.halaqa) : null;
  switch (action) {
    case "assign":
      if (!student.active) return { status: "skipped", reason: "inactive" };
      if (from === String(target._id)) return { status: "skipped", reason: "already" };
      return { status: "eligible", kind: from ? "transfer" : "assign", precondition: { active: true, halaqa: student.halaqa ? student.halaqa._id || student.halaqa : null }, update: { halaqa: target._id } };
    case "unassign":
      if (!from) return { status: "skipped", reason: "no_halaqa" };
      return { status: "eligible", precondition: { halaqa: student.halaqa._id || student.halaqa }, update: { halaqa: null } };
    case "deactivate":
      if (!student.active) return { status: "skipped", reason: "already_inactive" };
      return { status: "eligible", precondition: { active: true }, update: { active: false } };
    case "activate":
      if (student.active) return { status: "skipped", reason: "already_active" };
      return { status: "eligible", precondition: { active: false }, update: { active: true } };
    default:
      return { status: "skipped", reason: "not_found" };
  }
}

// POST /api/students/bulk { action, ids: [], halaqa?, preview? }
exports.bulkStudents = catchAsync(async (req, res) => {
  const { action, preview } = req.body || {};
  if (!ACTIONS.includes(action)) throw new AppError("العملية غير صحيحة", 400);
  if (!Array.isArray(req.body.ids) || !req.body.ids.length) throw new AppError("اختر طالبًا واحدًا على الأقل", 400);
  if (req.body.ids.length > MAX_IDS) throw new AppError(`الحد الأقصى ${MAX_IDS} طالب في العملية الواحدة`, 400);
  const ids = [...new Set(req.body.ids.map((id) => assertObjectId(id, "معرّف طالب غير صحيح")))];

  let target = null;
  if (action === "assign") {
    target = await Halaqa.findById(assertObjectId(req.body.halaqa, "اختر الحلقة")).populate("teacher", "name active");
    if (!target) throw new AppError("الحلقة غير موجودة", 400);
    if (target.program) throw new AppError("هذه مجموعة برنامج — وزّع الطلاب عليها من صفحة البرنامج", 400);
    if (!target.active) throw new AppError("الحلقة متوقفة — فعّلها أولًا أو اختر حلقة أخرى", 400);
  }

  const students = await Student.find({ _id: { $in: ids } }).populate("halaqa", "name").select("fullName active halaqa").lean();
  const byId = new Map(students.map((item) => [String(item._id), item]));
  const items = ids.map((id) => {
    const student = byId.get(id);
    const result = evaluate(action, student, target);
    return {
      id,
      name: student?.fullName ?? null,
      from: student?.halaqa ? { _id: student.halaqa._id, name: student.halaqa.name } : null,
      ...result,
    };
  });

  const warnings = [];
  if (target && target.teacher && target.teacher.active === false) warnings.push(`معلم الحلقة (${target.teacher.name}) حسابه متوقف`);
  const transfers = items.filter((item) => item.kind === "transfer").length;
  if (transfers) warnings.push(`${transfers} طالب سينتقل من حلقته الحالية. سجلاتهم التعليمية السابقة تبقى كما هي.`);

  const publicItem = ({ precondition, update, ...item }) => ({ ...item, reasonText: item.reason ? REASONS[item.reason] : null });

  if (preview) {
    return res.json({
      success: true,
      preview: true,
      data: {
        action,
        halaqa: target ? { _id: target._id, name: target.name, teacher: target.teacher?.name ?? null } : null,
        eligible: items.filter((item) => item.status === "eligible").length,
        skipped: items.filter((item) => item.status === "skipped").length,
        warnings,
        items: items.map(publicItem),
      },
    });
  }

  // تنفيذ ذري لكل طالب بشرطه المسبق
  await Promise.all(items.filter((item) => item.status === "eligible").map(async (item) => {
    const result = await Student.updateOne({ _id: item.id, ...item.precondition }, { $set: item.update });
    if (result.modifiedCount === 1) item.status = "done";
    else { item.status = "skipped"; item.reason = "conflict"; }
  }));

  const done = items.filter((item) => item.status === "done");
  if (done.length) {
    const labels = { assign: "توزيع", unassign: "إلغاء إسناد", deactivate: "إيقاف", activate: "إعادة تفعيل" };
    await audit.record(req.user, {
      action: `students.bulk_${action}`,
      entity: target ? { type: "halaqa", id: target._id, label: target.name } : { type: "students", label: `${done.length} طالب` },
      summary: `${labels[action]} ${done.length} طالب${target ? ` على ${target.name}` : ""}`,
      meta: {
        count: done.length,
        skipped: items.length - done.length,
        studentIds: done.map((item) => item.id),
        students: done.slice(0, 200).map((item) => ({ id: item.id, name: item.name, from: item.from?.name ?? null })),
      },
    });
  }

  res.json({
    success: true,
    message: `تم تنفيذ العملية على ${done.length} طالب${items.length - done.length ? `، ولم تُنفّذ على ${items.length - done.length}` : ""}`,
    data: {
      action,
      done: done.length,
      skipped: items.length - done.length,
      items: items.map(publicItem),
    },
  });
});
