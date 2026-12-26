// Phase 04 — البرامج المتخصصة.
// - البرنامج: بيانات + خطة بسيطة + معلمون/مشرفون.
// - المجموعة: حلقة (Halaqa) مرتبطة بالبرنامج، فتعمل الجلسات والحضور والمتابعة والواجبات كما هي.
// - التسجيل (Enrollment): عضوية الطالب في البرنامج ومجموعته، مع سجل تاريخي لا يُحذف.
const Program = require("../models/programModel");
const ProgramType = require("../models/programTypeModel");
const Enrollment = require("../models/enrollmentModel");
const Halaqa = require("../models/halaqaModel");
const HalaqaReport = require("../models/halaqaReportModel");
const FollowUp = require("../models/studentFollowUpModel");
const Homework = require("../models/homeworkModel");
const Student = require("../models/studentModel");
const User = require("../models/userModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const audit = require("../utils/audit");
const { notify } = require("../utils/notify");
const { assertObjectId } = require("../utils/validation");
const { escapeRegex } = require("../utils/accounts");
const { today, addDays, assertDay, parsePeriod } = require("../utils/dates");
const { normalizeDays, effectiveDays } = require("../utils/schedule");
const { parseMeetingLink } = require("../utils/enrollment");
const { sessionsInPeriod } = require("./educationController");
const SiteMedia = require("../models/siteMediaModel");
const { withImages } = require("../utils/programImages");

const { PROGRAM_STATUSES, DELIVERY_MODES } = Program;
const { ENROLLMENT_STATUSES } = Enrollment;
const STATUS_TEXT = { draft: "مسودة", open: "مفتوح للتسجيل", closed: "التسجيل مغلق", running: "جارٍ", completed: "مكتمل", paused: "متوقف" };
const ENROLLMENT_TEXT = {
  requested: "طلب جديد", under_review: "قيد المراجعة", awaiting_group: "في انتظار التوزيع", enrolled: "ملتحق",
  suspended: "موقوف", completed: "مكتمل", withdrawn: "منسحب", rejected: "مرفوض",
};
// مقاعد البرنامج: كل تسجيل مقبول لم ينتهِ. مقاعد المجموعة: الملتحق والموقوف (يحتفظ بمقعده).
const PROGRAM_SEAT_STATUSES = ["awaiting_group", "enrolled", "suspended"];
const GROUP_SEAT_STATUSES = ["enrolled", "suspended"];
const PENDING_STATUSES = ["requested", "under_review"];
const MAX_BULK = 200;
const STALE_REQUEST_DAYS = 3;

// ===== أدوات عامة =====
const text = (value, max, label) => {
  if (value === undefined) return undefined;
  if (value === null) return "";
  if (typeof value !== "string") throw new AppError(`${label} غير صحيح`, 400);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new AppError(`${label} أطول من ${max} حرف`, 400);
  return trimmed;
};
const textList = (value, maxItems, maxLength, label) => {
  if (value === undefined) return undefined;
  const list = typeof value === "string" ? value.split("\n") : value;
  if (!Array.isArray(list) || list.length > maxItems) throw new AppError(`${label} غير صحيحة`, 400);
  return list.map((item) => text(String(item ?? ""), maxLength, label)).filter(Boolean);
};
const positiveInt = (value, max, label) => {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > max) throw new AppError(`${label} غير صحيحة`, 400);
  return number;
};
const optionalDay = (value, label) => {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return assertDay(value, `${label} غير صحيح`);
};
const idStr = (value) => String(value?._id ?? value);
const includesId = (list, id) => (list || []).some((item) => idStr(item) === idStr(id));

async function ensureUsers(ids, role, label) {
  if (ids === undefined) return undefined;
  if (!Array.isArray(ids) || ids.length > 20) throw new AppError(`${label} غير صحيح`, 400);
  const unique = [...new Set(ids.map((id) => assertObjectId(id, `${label} غير صحيح`)))];
  const count = await User.countDocuments({ _id: { $in: unique }, role });
  if (count !== unique.length) throw new AppError(`${label} غير صحيح`, 400);
  return unique;
}

// تعارض الحالة مع التواريخ
function assertStatusDates({ status, startDate, endDate }) {
  const now = today();
  if (startDate && endDate && endDate < startDate) throw new AppError("تاريخ النهاية قبل تاريخ البداية", 400);
  if (["running", "completed"].includes(status) && startDate && startDate > now) {
    throw new AppError(`لا يمكن أن يكون البرنامج "${STATUS_TEXT[status]}" قبل تاريخ بدايته`, 400);
  }
  if (status === "open" && endDate && endDate < now) throw new AppError("انتهى البرنامج — لا يمكن فتح التسجيل فيه", 400);
}

// ===== النطاق =====
// المعلم/المشرف: البرامج المسند لها مباشرة، أو التي يعلّم/يشرف على إحدى مجموعاتها.
async function programFilterFor(user) {
  if (user.role === "admin") return {};
  if (user.role !== "teacher" && user.role !== "supervisor") return null;
  const field = user.role === "teacher" ? "teacher" : "supervisor";
  const listField = user.role === "teacher" ? "teachers" : "supervisors";
  const viaGroups = await Halaqa.distinct("program", { [field]: user._id, program: { $ne: null } });
  return { $or: [{ [listField]: user._id }, { _id: { $in: viaGroups } }, { contextualMembers: { $elemMatch: { user: user._id } } }] };
}

// الوصول: full = إدارة أو مسند للبرنامج كله، وإلا فقط مجموعاته
async function loadProgram(user, id) {
  const filter = await programFilterFor(user);
  if (filter === null) throw new AppError("ليس لديك صلاحية", 403);
  const program = await Program.findOne({ _id: assertObjectId(id, "البرنامج غير موجود"), ...filter });
  if (!program) throw new AppError("البرنامج غير موجود أو ليس ضمن صلاحياتك", 404);
  const full = user.role === "admin" || includesId(user.role === "teacher" ? program.teachers : program.supervisors, user._id);
  const groupFilter = { program: program._id };
  if (!full) groupFilter[user.role === "teacher" ? "teacher" : "supervisor"] = user._id;
  return { program, full, groupFilter };
}

// ===== الأنواع =====
async function seedTypes() {
  if (await ProgramType.estimatedDocumentCount()) return;
  await ProgramType.insertMany(ProgramType.DEFAULT_TYPES.map((name, order) => ({ name, order })), { ordered: false }).catch(() => {});
}

exports.listTypes = catchAsync(async (req, res) => {
  await seedTypes();
  const filter = req.user.role === "admin" && req.query.all === "true" ? {} : { active: true };
  const types = await ProgramType.find(filter).sort("order name").lean();
  res.json({ success: true, data: types });
});

exports.createType = catchAsync(async (req, res) => {
  const name = text(req.body.name, 60, "اسم النوع");
  if (!name) throw new AppError("اكتب اسم النوع", 400);
  if (await ProgramType.exists({ name })) throw new AppError("هذا النوع موجود بالفعل", 409);
  const last = await ProgramType.findOne().sort("-order").select("order").lean();
  const type = await ProgramType.create({ name, description: text(req.body.description, 200, "الوصف") || undefined, order: (last?.order ?? -1) + 1 });
  await audit.record(req.user, { action: "program_type.create", entity: { type: "program_type", id: type._id, label: name }, summary: `إضافة نوع برنامج ${name}` });
  res.status(201).json({ success: true, data: type });
});

exports.updateType = catchAsync(async (req, res) => {
  const type = await ProgramType.findById(assertObjectId(req.params.id, "النوع غير موجود"));
  if (!type) throw new AppError("النوع غير موجود", 404);
  const before = type.toObject();
  const name = text(req.body.name, 60, "اسم النوع");
  if (name !== undefined) {
    if (!name) throw new AppError("اكتب اسم النوع", 400);
    if (await ProgramType.exists({ name, _id: { $ne: type._id } })) throw new AppError("هذا النوع موجود بالفعل", 409);
    type.name = name;
  }
  const description = text(req.body.description, 200, "الوصف");
  if (description !== undefined) type.description = description || undefined;
  // التعطيل بدل الحذف: البرامج القديمة تحتفظ بنوعها
  if (typeof req.body.active === "boolean") type.active = req.body.active;
  await type.save();
  const changes = audit.diff(before, type.toObject(), ["name", "description", "active"]);
  if (changes.length) await audit.record(req.user, { action: "program_type.update", entity: { type: "program_type", id: type._id, label: type.name }, summary: `تعديل نوع البرنامج ${type.name}`, changes });
  res.json({ success: true, data: type });
});

// ===== البرامج =====
async function programValues(body, existing) {
  const values = {};
  const name = text(body.name, 120, "اسم البرنامج");
  if (name !== undefined) { if (!name) throw new AppError("اكتب اسم البرنامج", 400); values.name = name; }
  if (body.type !== undefined) {
    const type = await ProgramType.findById(assertObjectId(body.type, "اختر نوع البرنامج"));
    if (!type) throw new AppError("نوع البرنامج غير موجود", 400);
    if (!type.active && idStr(existing?.type) !== idStr(type._id)) throw new AppError("نوع البرنامج معطّل", 400);
    values.type = type._id;
  }
  [["description", 1000, "الوصف"], ["audience", 200, "الفئة المستهدفة"], ["goal", 500, "الهدف"], ["requirements", 500, "شروط الالتحاق"]]
    .forEach(([field, max, label]) => { const value = text(body[field], max, label); if (value !== undefined) values[field] = value; });
  if (body.deliveryMode !== undefined) {
    if (!DELIVERY_MODES.includes(body.deliveryMode)) throw new AppError("طريقة التقديم غير صحيحة", 400);
    values.deliveryMode = body.deliveryMode;
  }
  if (body.status !== undefined) {
    if (!PROGRAM_STATUSES.includes(body.status)) throw new AppError("حالة البرنامج غير صحيحة", 400);
    values.status = body.status;
  }
  const startDate = optionalDay(body.startDate, "تاريخ البداية");
  const endDate = optionalDay(body.endDate, "تاريخ النهاية");
  if (startDate !== undefined) values.startDate = startDate;
  if (endDate !== undefined) values.endDate = endDate;
  const capacity = positiveInt(body.capacity, 5000, "السعة");
  if (capacity !== undefined) values.capacity = capacity;
  if (body.imageId !== undefined) {
    values.imageId = body.imageId ? assertObjectId(body.imageId, "الصورة غير صحيحة") : null;
    if (values.imageId && !(await SiteMedia.exists({ _id: values.imageId, scanStatus: { $ne: "infected" } }))) throw new AppError("الصورة غير موجودة. أعد رفعها", 400);
  }
  if (body.parentRegistration !== undefined) values.parentRegistration = Boolean(body.parentRegistration);
  if (body.audiences !== undefined) {
    const allowed = ['student','teacher','supervisor','parent','admin','all'];
    if (!Array.isArray(body.audiences) || !body.audiences.length || body.audiences.some((x) => !allowed.includes(x))) throw new AppError("الفئات المستهدفة غير صحيحة", 400);
    values.audiences = [...new Set(body.audiences)];
  }
  if (body.registrationMode !== undefined) { if (!['direct','request','assignment'].includes(body.registrationMode)) throw new AppError("طريقة التسجيل غير صحيحة", 400); values.registrationMode = body.registrationMode; }
  if (body.pricing !== undefined) { if (!['free','paid'].includes(body.pricing)) throw new AppError("نوع الرسوم غير صحيح", 400); values.pricing = body.pricing; }
  if (body.fee !== undefined) { const fee = Number(body.fee); if (!Number.isFinite(fee) || fee < 0) throw new AppError("قيمة الرسوم غير صحيحة", 400); values.fee = fee; }
  if (body.contextualMembers !== undefined) {
    if (!Array.isArray(body.contextualMembers) || body.contextualMembers.length > 500) throw new AppError("مشاركو البرنامج غير صحيحين", 400);
    const roles = ['participant','trainer','supervisor']; const ids = [...new Set(body.contextualMembers.map((x) => assertObjectId(x.user, "المشارك غير صحيح")))];
    if (await User.countDocuments({ _id: { $in: ids }, active: true }) !== ids.length) throw new AppError("أحد المشاركين غير موجود أو معطل", 400);
    // يحافظ على حالة التسجيل والنتيجة للأعضاء الموجودين (Phase 06.3) عند إعادة إرسال القائمة
    const previous = new Map((existing?.contextualMembers || []).map((m) => [String(m.user), m]));
    values.contextualMembers = body.contextualMembers.map((x) => {
      if (!roles.includes(x.role)) throw new AppError("الدور السياقي غير صحيح", 400);
      const old = previous.get(String(x.user));
      return { ...(old ? { _id: old._id, status: old.status, enrolledAt: old.enrolledAt, completedAt: old.completedAt, outcome: old.outcome } : { enrolledAt: new Date() }), user: x.user, role: x.role, required: Boolean(x.required), progress: Number(x.progress) || 0 };
    });
  }
  const teachers = await ensureUsers(body.teachers, "teacher", "المعلم");
  const supervisors = await ensureUsers(body.supervisors, "supervisor", "المشرف");
  if (teachers !== undefined) values.teachers = teachers;
  if (supervisors !== undefined) values.supervisors = supervisors;
  if (body.plan !== undefined) values.plan = planValues(body.plan, existing?.plan);

  const merged = { ...(existing ? existing.toObject() : { status: "draft" }), ...values };
  assertStatusDates(merged);
  if (!merged.type) throw new AppError("اختر نوع البرنامج", 400);
  return values;
}

function planValues(plan, existingPlan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) throw new AppError("الخطة غير صحيحة", 400);
  if (plan.units !== undefined && (!Array.isArray(plan.units) || plan.units.length > 60)) throw new AppError("وحدات الخطة غير صحيحة", 400);
  const oldUnits = new Map((existingPlan?.units || []).map((unit) => [String(unit._id), unit]));
  return {
    objectives: textList(plan.objectives, 20, 200, "الأهداف") ?? existingPlan?.objectives ?? [],
    units: plan.units === undefined ? existingPlan?.units ?? [] : plan.units.map((unit) => {
      const title = text(unit?.title, 120, "عنوان الوحدة");
      if (!title) throw new AppError("اكتب عنوان كل وحدة في الخطة", 400);
      // الإبقاء على إنجاز الوحدة عند تعديل الخطة
      const old = unit._id && oldUnits.get(String(unit._id));
      return {
        ...(old ? { _id: old._id, completedAt: old.completedAt, completedBy: old.completedBy } : {}),
        title,
        period: text(unit.period, 60, "مدة الوحدة") || undefined,
        topics: textList(unit.topics, 30, 120, "الموضوعات") || [],
      };
    }),
    homework: text(plan.homework, 500, "الواجبات") ?? existingPlan?.homework,
    assessment: text(plan.assessment, 500, "التقييم") ?? existingPlan?.assessment,
    completionCriteria: text(plan.completionCriteria, 500, "معايير الإكمال") ?? existingPlan?.completionCriteria,
  };
}

// إحصاءات البرامج: المجموعات والملتحقون والطلبات
async function programStats(programIds) {
  const [groups, enrollments] = await Promise.all([
    Halaqa.aggregate([{ $match: { program: { $in: programIds } } }, { $group: { _id: "$program", count: { $sum: 1 } } }]),
    Enrollment.aggregate([
      { $match: { program: { $in: programIds } } },
      { $group: { _id: { program: "$program", status: "$status" }, count: { $sum: 1 } } },
    ]),
  ]);
  const groupMap = new Map(groups.map((row) => [String(row._id), row.count]));
  const counts = new Map();
  enrollments.forEach(({ _id, count }) => {
    const key = String(_id.program);
    if (!counts.has(key)) counts.set(key, {});
    counts.get(key)[_id.status] = count;
  });
  return (id) => {
    const byStatus = counts.get(String(id)) || {};
    return {
      groupsCount: groupMap.get(String(id)) || 0,
      enrollmentCounts: byStatus,
      enrolledCount: byStatus.enrolled || 0,
      pendingCount: PENDING_STATUSES.reduce((sum, status) => sum + (byStatus[status] || 0), 0),
      seatsTaken: PROGRAM_SEAT_STATUSES.reduce((sum, status) => sum + (byStatus[status] || 0), 0),
    };
  };
}

const planProgress = (plan) => {
  const units = plan?.units || [];
  const done = units.filter((unit) => unit.completedAt).length;
  return { total: units.length, done, percent: units.length ? Math.round((done / units.length) * 100) : null };
};

// GET /api/programs?status=&type=&keyword=&deliveryMode=
exports.listPrograms = catchAsync(async (req, res) => {
  const filter = await programFilterFor(req.user);
  if (filter === null) throw new AppError("ليس لديك صلاحية", 403);
  if (typeof req.query.status === "string" && PROGRAM_STATUSES.includes(req.query.status)) filter.status = req.query.status;
  if (typeof req.query.deliveryMode === "string" && DELIVERY_MODES.includes(req.query.deliveryMode)) filter.deliveryMode = req.query.deliveryMode;
  if (typeof req.query.type === "string" && req.query.type) filter.type = assertObjectId(req.query.type, "النوع غير صحيح");
  if (typeof req.query.keyword === "string" && req.query.keyword.trim()) filter.name = { $regex: escapeRegex(req.query.keyword.trim()), $options: "i" };
  const programs = await Program.find(filter).populate("type", "name").populate("teachers", "name").populate("supervisors", "name")
    .sort("-createdAt").limit(300).lean();
  const statsFor = await programStats(programs.map((item) => item._id));
  await withImages(programs);
  res.json({
    success: true,
    results: programs.length,
    data: programs.map((program) => ({ ...program, plan: undefined, planProgress: planProgress(program.plan), ...statsFor(program._id) })),
  });
});

exports.createProgram = catchAsync(async (req, res) => {
  const values = await programValues(req.body || {}, null);
  if (!values.name) throw new AppError("اكتب اسم البرنامج", 400);
  const program = await Program.create(values);
  await audit.record(req.user, {
    action: "program.create",
    entity: { type: "program", id: program._id, label: program.name },
    summary: `إنشاء البرنامج ${program.name}`,
    meta: { status: program.status, deliveryMode: program.deliveryMode },
  });
  res.status(201).json({ success: true, data: program });
});

exports.updateProgram = catchAsync(async (req, res) => {
  const program = await Program.findById(assertObjectId(req.params.id, "البرنامج غير موجود"));
  if (!program) throw new AppError("البرنامج غير موجود", 404);
  const before = program.toObject();
  const values = await programValues(req.body || {}, program);
  program.set(values);
  await program.save();
  const changes = audit.diff(before, program.toObject(), ["name", "type", "status", "deliveryMode", "startDate", "endDate", "capacity", "teachers", "supervisors", "parentRegistration", "imageId"]);
  if (changes.length || values.plan) {
    const fields = changes.map((item) => item.field);
    await audit.record(req.user, {
      action: fields.includes("status") ? "program.status" : fields.some((field) => ["teachers", "supervisors"].includes(field)) ? "program.staff" : "program.update",
      entity: { type: "program", id: program._id, label: program.name },
      summary: `تعديل البرنامج ${program.name}`,
      changes,
    });
  }
  res.json({ success: true, data: program });
});

// تفاصيل المجموعات (مع العدد والسعة)
async function groupRows(filter, { withLink }) {
  const groups = await Halaqa.find(filter).populate("teacher", "name").populate("supervisor", "name").sort("name").lean();
  const ids = groups.map((group) => group._id);
  const [seats, lastSessions] = await Promise.all([
    Enrollment.aggregate([
      { $match: { group: { $in: ids }, status: { $in: GROUP_SEAT_STATUSES } } },
      { $group: { _id: { group: "$group", status: "$status" }, count: { $sum: 1 } } },
    ]),
    HalaqaReport.aggregate([{ $match: { halaqa: { $in: ids } } }, { $group: { _id: "$halaqa", last: { $max: "$date" } } }]),
  ]);
  const seatMap = new Map();
  seats.forEach(({ _id, count }) => {
    const key = String(_id.group);
    if (!seatMap.has(key)) seatMap.set(key, { enrolled: 0, suspended: 0 });
    seatMap.get(key)[_id.status] = count;
  });
  const lastMap = new Map(lastSessions.map((row) => [String(row._id), row.last]));
  return groups.map((group) => {
    const counts = seatMap.get(String(group._id)) || { enrolled: 0, suspended: 0 };
    const taken = counts.enrolled + counts.suspended;
    return {
      _id: group._id,
      name: group.name,
      teacher: group.teacher,
      supervisor: group.supervisor,
      days: group.days,
      effectiveDays: effectiveDays(group),
      startTime: group.startTime,
      location: group.location,
      deliveryMode: group.deliveryMode || "in_person",
      ...(withLink ? { meetingLink: group.meetingLink || null } : {}),
      capacity: group.capacity ?? null,
      active: group.active,
      enrolledCount: counts.enrolled,
      suspendedCount: counts.suspended,
      seatsLeft: group.capacity ? Math.max(0, group.capacity - taken) : null,
      full: Boolean(group.capacity && taken >= group.capacity),
      lastSessionAt: lastMap.get(String(group._id)) || null,
    };
  });
}

const enrollmentView = (item, { admin }) => ({
  _id: item._id,
  student: item.student ? { _id: item.student._id, fullName: item.student.fullName, active: item.student.active, level: item.student.level } : null,
  group: item.group ? { _id: item.group._id, name: item.group.name } : null,
  status: item.status,
  joinedAt: item.joinedAt || null,
  source: item.source,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
  // رسائل التسجيل والسجل التاريخي للإدارة فقط
  ...(admin ? { parentNote: item.parentNote || null, adminMessage: item.adminMessage || null, history: item.history } : {}),
});

// GET /api/programs/:id
exports.getProgram = catchAsync(async (req, res) => {
  const { program, full, groupFilter } = await loadProgram(req.user, req.params.id);
  await program.populate([{ path: "type", select: "name active" }, { path: "teachers", select: "name" }, { path: "supervisors", select: "name" }, { path: "contextualMembers.user", select: "name role active" }]);
  const admin = req.user.role === "admin";
  const groups = await groupRows(groupFilter, { withLink: true });
  const enrollmentFilter = { program: program._id };
  if (!full) enrollmentFilter.group = { $in: groups.map((group) => group._id) };
  const [enrollments, statsFor] = await Promise.all([
    Enrollment.find(enrollmentFilter).populate("student", "fullName active level").populate("group", "name")
      .populate("history.toGroup", "name").populate("history.fromGroup", "name").sort("-updatedAt").limit(1000).lean(),
    programStats([program._id]),
  ]);
  const [view] = await withImages([program.toObject()]);
  res.json({
    success: true,
    data: {
      ...view,
      access: { full, admin, canEditPlan: admin || (req.user.role === "teacher" && full) },
      planProgress: planProgress(program.plan),
      ...statsFor(program._id),
      groups,
      enrollments: enrollments.map((item) => enrollmentView(item, { admin })),
    },
  });
});

// PATCH /api/programs/:id/plan/units/:unitId { done } — إنجاز وحدة (الإدارة أو معلم البرنامج)
exports.markUnit = catchAsync(async (req, res) => {
  const { program, full } = await loadProgram(req.user, req.params.id);
  if (!(req.user.role === "admin" || (req.user.role === "teacher" && full))) throw new AppError("ليس لديك صلاحية تعديل الخطة", 403);
  const unit = program.plan?.units?.id(assertObjectId(req.params.unitId, "الوحدة غير موجودة"));
  if (!unit) throw new AppError("الوحدة غير موجودة", 404);
  const done = Boolean(req.body.done);
  unit.completedAt = done ? new Date() : null;
  unit.completedBy = done ? req.user._id : undefined;
  await program.save();
  res.json({ success: true, data: { unit, planProgress: planProgress(program.plan) } });
});

// ===== المجموعات =====
const GROUP_FIELDS = ["name", "teacher", "supervisor", "days", "startTime", "location", "deliveryMode", "meetingLink", "capacity", "active"];

async function groupValues(body, program, existing) {
  const values = {};
  const name = text(body.name, 100, "اسم المجموعة");
  if (name !== undefined) { if (!name) throw new AppError("اكتب اسم المجموعة", 400); values.name = name; }
  if (body.teacher !== undefined) {
    const teacher = await User.findOne({ _id: assertObjectId(body.teacher, "اختر المعلم"), role: "teacher" });
    if (!teacher) throw new AppError("حساب المعلم غير صحيح", 400);
    if (!teacher.active) throw new AppError("حساب المعلم غير نشط", 400);
    values.teacher = teacher._id;
  }
  if (body.supervisor !== undefined) {
    if (body.supervisor === null || body.supervisor === "") values.supervisor = null;
    else {
      const supervisor = await User.findOne({ _id: assertObjectId(body.supervisor, "حساب المشرف غير صحيح"), role: "supervisor" });
      if (!supervisor) throw new AppError("حساب المشرف غير صحيح", 400);
      values.supervisor = supervisor._id;
    }
  }
  if (body.days !== undefined) {
    const days = normalizeDays(body.days);
    if (days === null) throw new AppError("أيام المجموعة غير صحيحة", 400);
    values.days = days;
  }
  if (body.startTime !== undefined) {
    if (body.startTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.startTime)) throw new AppError("وقت البداية غير صحيح", 400);
    values.startTime = body.startTime || null;
  }
  const location = text(body.location, 120, "المكان");
  if (location !== undefined) values.location = location || null;
  if (body.deliveryMode !== undefined) {
    if (!DELIVERY_MODES.includes(body.deliveryMode)) throw new AppError("طريقة التقديم غير صحيحة", 400);
    values.deliveryMode = body.deliveryMode;
  }
  const link = parseMeetingLink(body.meetingLink);
  if (link !== undefined) values.meetingLink = link;
  const capacity = positiveInt(body.capacity, 1000, "سعة المجموعة");
  if (capacity !== undefined) values.capacity = capacity;
  if (typeof body.active === "boolean") values.active = body.active;
  if (!existing && !values.teacher) throw new AppError("اختر معلم المجموعة", 400);
  if (!existing && !values.deliveryMode) values.deliveryMode = program.deliveryMode === "online" ? "online" : "in_person";
  return values;
}

// POST /api/programs/:id/groups
exports.createGroup = catchAsync(async (req, res) => {
  const program = await Program.findById(assertObjectId(req.params.id, "البرنامج غير موجود"));
  if (!program) throw new AppError("البرنامج غير موجود", 404);
  if (program.status === "completed") throw new AppError("البرنامج مكتمل — لا يمكن إضافة مجموعات", 400);
  const values = await groupValues(req.body || {}, program, null);
  Object.keys(values).forEach((key) => { if (values[key] === null) delete values[key]; });
  const group = await Halaqa.create({ ...values, program: program._id });
  await audit.record(req.user, {
    action: "program.group_create",
    entity: { type: "halaqa", id: group._id, label: group.name },
    summary: `إنشاء المجموعة ${group.name} في البرنامج ${program.name}`,
    meta: { program: program._id, teacher: group.teacher, supervisor: group.supervisor },
  });
  res.status(201).json({ success: true, data: group });
});

// PATCH /api/programs/:id/groups/:groupId
exports.updateGroup = catchAsync(async (req, res) => {
  const program = await Program.findById(assertObjectId(req.params.id, "البرنامج غير موجود"));
  if (!program) throw new AppError("البرنامج غير موجود", 404);
  const group = await Halaqa.findOne({ _id: assertObjectId(req.params.groupId, "المجموعة غير موجودة"), program: program._id });
  if (!group) throw new AppError("المجموعة غير موجودة", 404);
  const before = group.toObject();
  const values = await groupValues(req.body || {}, program, group);
  if (values.capacity) {
    const taken = await Enrollment.countDocuments({ group: group._id, status: { $in: GROUP_SEAT_STATUSES } });
    if (values.capacity < taken) throw new AppError(`في المجموعة ${taken} طالب — السعة لا تقل عن ذلك`, 400);
  }
  Object.entries(values).forEach(([key, value]) => { group.set(key, value === null ? undefined : value); });
  await group.save();
  const changes = audit.diff(before, group.toObject(), GROUP_FIELDS.filter((field) => field !== "meetingLink"));
  if (before.meetingLink !== group.meetingLink) changes.push({ field: "meetingLink", from: before.meetingLink ? "محدد" : null, to: group.meetingLink ? "محدد" : null });
  if (changes.length) {
    const fields = changes.map((item) => item.field);
    await audit.record(req.user, {
      action: fields.includes("teacher") ? "halaqa.teacher_change" : fields.includes("supervisor") ? "halaqa.supervisor_change" : "program.group_update",
      entity: { type: "halaqa", id: group._id, label: group.name },
      summary: `تعديل المجموعة ${group.name} في البرنامج ${program.name}`,
      changes,
    });
  }
  res.json({ success: true, data: group });
});

// ===== التسجيل والعمليات الجماعية =====
const historyEntry = (user, action, extra = {}) => ({ at: new Date(), by: user._id, byName: user.name, action, ...extra });

// عدادات المقاعد تُحدَّث أثناء العملية الجماعية حتى لا تتجاوز السعة داخل نفس العملية
async function seatCounter(program) {
  const [programTaken, groupRowsAgg] = await Promise.all([
    Enrollment.countDocuments({ program: program._id, status: { $in: PROGRAM_SEAT_STATUSES } }),
    Enrollment.aggregate([
      { $match: { program: program._id, status: { $in: GROUP_SEAT_STATUSES }, group: { $ne: null } } },
      { $group: { _id: "$group", count: { $sum: 1 } } },
    ]),
  ]);
  const groups = new Map(groupRowsAgg.map((row) => [String(row._id), row.count]));
  return {
    programTaken,
    group: (id) => groups.get(String(id)) || 0,
    addGroup(id, delta) { groups.set(String(id), (groups.get(String(id)) || 0) + delta); },
  };
}

const ACTIONS = {
  // قبول الطلب: إلى مجموعة مباشرة (لو حُددت) أو "في انتظار التوزيع"
  accept: { from: ["requested", "under_review"], label: "قبول" },
  request_info: { from: ["requested", "under_review"], label: "طلب معلومات إضافية" },
  reject: { from: ["requested", "under_review", "awaiting_group"], label: "رفض" },
  assign: { from: ["awaiting_group", "requested", "under_review"], label: "توزيع على مجموعة", needsGroup: true },
  transfer: { from: ["enrolled", "suspended"], label: "نقل", needsGroup: true },
  suspend: { from: ["enrolled"], label: "إيقاف" },
  reactivate: { from: ["suspended"], label: "إعادة تفعيل" },
  complete: { from: ["enrolled", "suspended"], label: "إكمال" },
  withdraw: { from: ["requested", "under_review", "awaiting_group", "enrolled", "suspended"], label: "انسحاب" },
};

// يقيّم عنصرًا واحدًا: { ok, next, reason } — بدون كتابة
function evaluateAction(action, enrollment, { group, counter, program, override }) {
  const spec = ACTIONS[action];
  if (!enrollment) return { ok: false, reason: "not_found" };
  if (!spec.from.includes(enrollment.status)) return { ok: false, reason: "invalid_status" };
  if (program.status === "completed" && !["complete", "withdraw", "reject"].includes(action)) return { ok: false, reason: "program_completed" };
  const targetGroup = action === "accept" ? group : spec.needsGroup ? group : action === "reactivate" ? { _id: enrollment.group } : null;
  if (action === "transfer" && idStr(enrollment.group) === idStr(group._id)) return { ok: false, reason: "same_group" };

  // سعة البرنامج: عند دخول المقاعد من حالة طلب
  const entersProgram = PENDING_STATUSES.includes(enrollment.status) && ["accept", "assign"].includes(action);
  if (entersProgram && program.capacity && counter.programTaken >= program.capacity && !override) return { ok: false, reason: "program_full" };

  // سعة المجموعة: عند دخول مجموعة جديدة أو العودة لها
  if (targetGroup?._id && ["accept", "assign", "transfer"].includes(action)) {
    if (group.capacity && counter.group(group._id) >= group.capacity && !override) return { ok: false, reason: "group_full" };
  }
  let next = enrollment.status;
  if (action === "accept") next = group ? "enrolled" : "awaiting_group";
  if (action === "request_info") next = "under_review";
  if (action === "reject") next = "rejected";
  if (action === "assign" || action === "reactivate") next = "enrolled";
  if (action === "suspend") next = "suspended";
  if (action === "complete") next = "completed";
  if (action === "withdraw") next = "withdrawn";
  return { ok: true, next, entersProgram };
}

const REASON_TEXT = {
  not_found: "غير موجود", invalid_status: "الحالة الحالية لا تسمح بهذه العملية", program_full: "اكتملت سعة البرنامج",
  group_full: "اكتملت سعة المجموعة", same_group: "الطالب في هذه المجموعة بالفعل", program_completed: "البرنامج مكتمل",
  duplicate: "مسجل بالفعل في هذا البرنامج", inactive_student: "الطالب غير نشط",
};

async function targetGroupFor(program, groupId, required) {
  if (!groupId) {
    if (required) throw new AppError("اختر المجموعة", 400);
    return null;
  }
  const group = await Halaqa.findOne({ _id: assertObjectId(groupId, "المجموعة غير صحيحة"), program: program._id });
  if (!group) throw new AppError("المجموعة ليست ضمن هذا البرنامج", 400);
  if (!group.active) throw new AppError("المجموعة متوقفة", 400);
  return group;
}

// إشعار ولي الأمر بتغيّر حالة التسجيل (بدون ملاحظات داخلية)
async function notifyParents(entries, program) {
  if (!entries.length) return;
  const students = await Student.find({ _id: { $in: entries.map((item) => item.student) } }).select("fullName parent userAccount").lean();
  const byId = new Map(students.map((student) => [String(student._id), student]));
  const list = [];
  entries.forEach(({ student, status, id, at }) => {
    const info = byId.get(String(student));
    if (!info) return;
    const title = `${info.fullName}: ${ENROLLMENT_TEXT[status]} — ${program.name}`;
    const key = `enrollment:${id}:${status}:${at}`;
    if (info.parent) list.push({ user: info.parent, key, type: "program", title, link: "/dashboard/programs" });
    if (info.userAccount && ["enrolled", "completed"].includes(status)) list.push({ user: info.userAccount, key, type: "program", title, link: "/dashboard/programs" });
  });
  await notify(list);
}

// POST /api/programs/:id/enrollments/bulk { action, ids, group?, message?, override?, preview? }
exports.bulkEnrollments = catchAsync(async (req, res) => {
  const { action, preview } = req.body || {};
  if (!ACTIONS[action]) throw new AppError("العملية غير صحيحة", 400);
  if (!Array.isArray(req.body.ids) || !req.body.ids.length) throw new AppError("اختر تسجيلًا واحدًا على الأقل", 400);
  if (req.body.ids.length > MAX_BULK) throw new AppError(`الحد الأقصى ${MAX_BULK} في العملية الواحدة`, 400);
  const ids = [...new Set(req.body.ids.map((id) => assertObjectId(id, "معرّف غير صحيح")))];
  const program = await Program.findById(assertObjectId(req.params.id, "البرنامج غير موجود"));
  if (!program) throw new AppError("البرنامج غير موجود", 404);
  const group = await targetGroupFor(program, req.body.group, ACTIONS[action].needsGroup);
  const message = text(req.body.message, 500, "الرسالة");
  if (action === "request_info" && !message) throw new AppError("اكتب المعلومات المطلوبة من ولي الأمر", 400);
  const override = req.body.override === true;

  const enrollments = await Enrollment.find({ _id: { $in: ids }, program: program._id }).populate("student", "fullName active").populate("group", "name");
  const byId = new Map(enrollments.map((item) => [String(item._id), item]));
  const counter = await seatCounter(program);
  const items = [];
  const applied = [];
  for (const id of ids) {
    const enrollment = byId.get(id);
    const result = evaluateAction(action, enrollment, { group, counter, program, override });
    const item = {
      id,
      name: enrollment?.student?.fullName ?? null,
      from: enrollment ? { status: enrollment.status, group: enrollment.group ? { _id: enrollment.group._id, name: enrollment.group.name } : null } : null,
      status: result.ok ? "ok" : "skipped",
      ...(result.ok ? { to: result.next } : { reason: result.reason, reasonText: REASON_TEXT[result.reason] }),
    };
    items.push(item);
    if (!result.ok) continue;
    // تحديث العدادات لما بعد هذا العنصر
    if (result.entersProgram) counter.programTaken += 1;
    if (["rejected", "completed", "withdrawn"].includes(result.next) && PROGRAM_SEAT_STATUSES.includes(enrollment.status)) counter.programTaken -= 1;
    const leavesGroup = enrollment.group && (["transfer"].includes(action) || ["completed", "withdrawn"].includes(result.next));
    if (leavesGroup && GROUP_SEAT_STATUSES.includes(enrollment.status)) counter.addGroup(enrollment.group._id, -1);
    if (group && ["accept", "assign", "transfer"].includes(action) && GROUP_SEAT_STATUSES.includes(result.next)) counter.addGroup(group._id, 1);
    applied.push({ enrollment, next: result.next, leavesGroup });
  }

  const summary = { total: items.length, ok: items.filter((item) => item.status === "ok").length };
  summary.skipped = summary.total - summary.ok;
  if (preview) return res.json({ success: true, preview: true, data: { action, items, summary } });

  const now = today();
  const notices = [];
  let failed = 0;
  for (const { enrollment, next, leavesGroup } of applied) {
    const previous = enrollment.status;
    const fromGroup = enrollment.group?._id;
    const entry = historyEntry(req.user, action, { from: previous, to: next, ...(override ? { note: "تجاوز السعة بقرار الإدارة" } : {}) });
    if (group && ["accept", "assign", "transfer"].includes(action)) {
      enrollment.group = group._id;
      entry.toGroup = group._id;
      if (fromGroup) entry.fromGroup = fromGroup;
    } else if (leavesGroup) {
      entry.fromGroup = fromGroup;
    }
    if (next === "enrolled" && !enrollment.joinedAt) enrollment.joinedAt = now;
    if (["request_info", "reject"].includes(action) && message) { enrollment.adminMessage = message; entry.note = message; }
    enrollment.status = next;
    enrollment.history.push(entry);
    try {
      await enrollment.save();
      if (next !== previous) notices.push({ student: enrollment.student._id, status: next, id: enrollment._id, at: entry.at.getTime() });
    } catch (error) {
      failed += 1;
      const item = items.find((row) => row.id === String(enrollment._id));
      Object.assign(item, { status: "failed", reason: "error", reasonText: "تعذر الحفظ" });
    }
  }
  summary.ok -= failed;
  summary.failed = failed;
  await audit.record(req.user, {
    action: `program.enrollment_${action}`,
    entity: { type: "program", id: program._id, label: program.name },
    summary: `${ACTIONS[action].label}: ${summary.ok} من ${summary.total} في البرنامج ${program.name}`,
    meta: { action, group: group?._id, override, summary, ids: items.filter((item) => item.status === "ok").map((item) => item.id) },
  });
  await notifyParents(notices, program);
  res.json({ success: true, data: { action, items, summary } });
});

// POST /api/programs/:id/enrollments { students: [ids], group?, preview?, override? } — تسجيل مباشر من الإدارة
exports.addEnrollments = catchAsync(async (req, res) => {
  const program = await Program.findById(assertObjectId(req.params.id, "البرنامج غير موجود"));
  if (!program) throw new AppError("البرنامج غير موجود", 404);
  if (program.status === "completed") throw new AppError("البرنامج مكتمل — لا يمكن التسجيل فيه", 400);
  const list = req.body?.students;
  if (!Array.isArray(list) || !list.length) throw new AppError("اختر طالبًا واحدًا على الأقل", 400);
  if (list.length > MAX_BULK) throw new AppError(`الحد الأقصى ${MAX_BULK} طالب في العملية الواحدة`, 400);
  const ids = [...new Set(list.map((id) => assertObjectId(id, "معرّف طالب غير صحيح")))];
  const group = await targetGroupFor(program, req.body.group, false);
  const override = req.body.override === true;

  const [students, existing, counter] = await Promise.all([
    Student.find({ _id: { $in: ids } }).select("fullName active").lean(),
    Enrollment.find({ program: program._id, student: { $in: ids }, open: true }).select("student status").lean(),
    seatCounter(program),
  ]);
  const byId = new Map(students.map((item) => [String(item._id), item]));
  const openSet = new Set(existing.map((item) => String(item.student)));
  const items = ids.map((id) => {
    const student = byId.get(id);
    const base = { id, name: student?.fullName ?? null };
    if (!student) return { ...base, status: "skipped", reason: "not_found", reasonText: REASON_TEXT.not_found };
    if (!student.active) return { ...base, status: "skipped", reason: "inactive_student", reasonText: REASON_TEXT.inactive_student };
    if (openSet.has(id)) return { ...base, status: "skipped", reason: "duplicate", reasonText: REASON_TEXT.duplicate };
    if (program.capacity && counter.programTaken >= program.capacity && !override) return { ...base, status: "skipped", reason: "program_full", reasonText: REASON_TEXT.program_full };
    if (group?.capacity && counter.group(group._id) >= group.capacity && !override) return { ...base, status: "skipped", reason: "group_full", reasonText: REASON_TEXT.group_full };
    counter.programTaken += 1;
    if (group) counter.addGroup(group._id, 1);
    return { ...base, status: "ok", to: group ? "enrolled" : "awaiting_group" };
  });
  const summary = { total: items.length, ok: items.filter((item) => item.status === "ok").length };
  summary.skipped = summary.total - summary.ok;
  if (req.body.preview) return res.json({ success: true, preview: true, data: { items, summary } });

  const now = today();
  let failed = 0;
  const notices = [];
  for (const item of items.filter((row) => row.status === "ok")) {
    try {
      const enrollment = await Enrollment.create({
        student: item.id, program: program._id, group: group?._id ?? null, status: item.to, source: "admin",
        joinedAt: group ? now : undefined,
        history: [historyEntry(req.user, "add", { to: item.to, ...(group ? { toGroup: group._id } : {}), ...(override ? { note: "تجاوز السعة بقرار الإدارة" } : {}) })],
      });
      notices.push({ student: enrollment.student, status: enrollment.status, id: enrollment._id, at: 0 });
    } catch (error) {
      // index فريد: تسجيل متزامن لنفس الطالب
      failed += 1;
      Object.assign(item, { status: "skipped", reason: error.code === 11000 ? "duplicate" : "error", reasonText: error.code === 11000 ? REASON_TEXT.duplicate : "تعذر الحفظ" });
    }
  }
  summary.ok -= failed;
  summary.skipped += failed;
  await audit.record(req.user, {
    action: "program.enrollment_add",
    entity: { type: "program", id: program._id, label: program.name },
    summary: `تسجيل ${summary.ok} طالب في البرنامج ${program.name}`,
    meta: { group: group?._id, override, summary },
  });
  await notifyParents(notices, program);
  res.status(201).json({ success: true, data: { items, summary } });
});

// ===== لوحة البرامج: أرقام + "يحتاج إلى متابعة" (بيانات حقيقية فقط) =====
exports.getOverview = catchAsync(async (req, res) => {
  const now = today();
  const programs = await Program.find({}).select("name status deliveryMode startDate endDate capacity").lean();
  const active = programs.filter((item) => ["open", "closed", "running"].includes(item.status));
  const activeIds = active.map((item) => item._id);
  const [statusCounts, groups, pendingRequests, staleRequests, awaitingGroup, statsFor] = await Promise.all([
    Enrollment.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    groupRows({ program: { $in: activeIds }, active: true }, { withLink: true }),
    Enrollment.countDocuments({ status: { $in: PENDING_STATUSES } }),
    Enrollment.countDocuments({ status: { $in: PENDING_STATUSES }, updatedAt: { $lt: new Date(Date.now() - STALE_REQUEST_DAYS * 86400000) } }),
    Enrollment.countDocuments({ status: "awaiting_group" }),
    programStats(activeIds),
  ]);
  const groupPrograms = await Halaqa.find({ _id: { $in: groups.map((g) => g._id) } }).select("program").lean();
  const programOf = new Map(groupPrograms.map((g) => [String(g._id), String(g.program)]));
  const nameOf = new Map(programs.map((p) => [String(p._id), p.name]));
  const since = addDays(now, -7);
  const recent = await HalaqaReport.distinct("halaqa", { halaqa: { $in: groups.map((g) => g._id) }, date: { $gte: new Date(`${since}T00:00:00Z`) } });
  const recentSet = new Set(recent.map(String));

  const attention = [];
  const add = (key, title, count, extra = {}) => { if (count) attention.push({ key, title, count, ...extra }); };
  add("pending", "طلبات تسجيل بانتظار القرار", pendingRequests, { filter: { enrollmentStatus: "requested" } });
  add("stale", `طلبات لم يُرد عليها منذ أكثر من ${STALE_REQUEST_DAYS} أيام`, staleRequests);
  add("awaiting", "طلاب مقبولون في انتظار التوزيع على مجموعة", awaitingGroup);
  const full = groups.filter((g) => g.full);
  add("full_groups", "مجموعات اكتملت سعتها", full.length, { items: full.map((g) => ({ _id: g._id, name: g.name, program: programOf.get(String(g._id)), programName: nameOf.get(programOf.get(String(g._id))) })) });
  const noLink = groups.filter((g) => g.deliveryMode !== "in_person" && !g.meetingLink);
  add("no_link", "مجموعات أونلاين بدون رابط اجتماع", noLink.length, { items: noLink.map((g) => ({ _id: g._id, name: g.name, program: programOf.get(String(g._id)), programName: nameOf.get(programOf.get(String(g._id))) })) });
  const idle = groups.filter((g) => active.find((p) => String(p._id) === programOf.get(String(g._id)))?.status === "running" && !recentSet.has(String(g._id)));
  add("idle_groups", "مجموعات برامج جارية بدون جلسات آخر 7 أيام", idle.length, { items: idle.map((g) => ({ _id: g._id, name: g.name, program: programOf.get(String(g._id)), programName: nameOf.get(programOf.get(String(g._id))) })) });
  const noGroups = active.filter((p) => !statsFor(p._id).groupsCount);
  add("no_groups", "برامج نشطة بدون مجموعات", noGroups.length, { items: noGroups.map((p) => ({ program: p._id, programName: p.name })) });
  const overdue = programs.filter((p) => ["open", "closed", "running"].includes(p.status) && p.endDate && p.endDate < now);
  add("past_end", "برامج انتهى تاريخها ولم تُغلق", overdue.length, { items: overdue.map((p) => ({ program: p._id, programName: p.name })) });
  const ending = programs.filter((p) => p.status === "running" && p.endDate && p.endDate >= now && p.endDate <= addDays(now, 7));
  add("ending", "برامج تنتهي خلال 7 أيام", ending.length, { items: ending.map((p) => ({ program: p._id, programName: p.name })) });

  const programCounts = Object.fromEntries(PROGRAM_STATUSES.map((status) => [status, programs.filter((p) => p.status === status).length]));
  res.json({
    success: true,
    data: {
      programs: { total: programs.length, byStatus: programCounts, online: programs.filter((p) => p.deliveryMode !== "in_person").length },
      enrollments: Object.fromEntries(ENROLLMENT_STATUSES.map((status) => [status, statusCounts.find((row) => row._id === status)?.count || 0])),
      groups: { active: groups.length },
      attention,
    },
  });
});

// ===== تقرير البرامج =====
// GET /api/programs/report?program=&group=&teacher=&supervisor=&status=&from=&to=
exports.getReport = catchAsync(async (req, res) => {
  const period = parsePeriod(req.query);
  const scope = await programFilterFor(req.user);
  if (scope === null) throw new AppError("ليس لديك صلاحية", 403);
  const programFilter = { ...scope };
  if (typeof req.query.program === "string" && req.query.program) programFilter._id = assertObjectId(req.query.program, "البرنامج غير صحيح");
  const programs = await Program.find(programFilter).populate("type", "name").select("name status type deliveryMode teachers supervisors").lean();
  const programIds = programs.map((p) => p._id);

  const groupFilter = { program: { $in: programIds } };
  if (req.user.role !== "admin") {
    const full = programs.filter((p) => includesId(req.user.role === "teacher" ? p.teachers : p.supervisors, req.user._id)).map((p) => p._id);
    groupFilter.$or = [{ program: { $in: full } }, { [req.user.role]: req.user._id }];
  }
  if (typeof req.query.group === "string" && req.query.group) groupFilter._id = assertObjectId(req.query.group, "المجموعة غير صحيحة");
  if (typeof req.query.teacher === "string" && req.query.teacher) groupFilter.teacher = assertObjectId(req.query.teacher, "المعلم غير صحيح");
  if (typeof req.query.supervisor === "string" && req.query.supervisor) groupFilter.supervisor = assertObjectId(req.query.supervisor, "المشرف غير صحيح");
  const groups = await Halaqa.find(groupFilter).populate("teacher", "name").populate("supervisor", "name").select("name program teacher supervisor deliveryMode active").lean();
  const groupIds = groups.map((g) => g._id);
  const status = typeof req.query.status === "string" && ENROLLMENT_STATUSES.includes(req.query.status) ? req.query.status : null;

  const groupFiltered = Boolean(req.query.group || req.query.teacher || req.query.supervisor);
  const enrollmentMatch = groupFiltered ? { group: { $in: groupIds } } : { program: { $in: programIds } };
  if (req.user.role !== "admin" && !groupFiltered) enrollmentMatch.$or = [{ group: { $in: groupIds } }, { program: { $in: programs.filter((p) => includesId(req.user.role === "teacher" ? p.teachers : p.supervisors, req.user._id)).map((p) => p._id) } }];
  if (status) enrollmentMatch.status = status;

  const sessions = await sessionsInPeriod({ halaqa: { $in: groupIds } }, period.from, period.to);
  const sessionIds = sessions.map((s) => s._id);
  const [enrollmentRows, attendance, homework] = await Promise.all([
    Enrollment.aggregate([
      { $match: enrollmentMatch },
      { $group: { _id: { program: "$program", group: "$group", status: "$status" }, count: { $sum: 1 } } },
    ]),
    FollowUp.aggregate([
      { $match: { report: { $in: sessionIds } } },
      { $group: { _id: { report: "$report", attendance: "$attendance" }, count: { $sum: 1 } } },
    ]),
    Homework.aggregate([
      { $match: { halaqa: { $in: groupIds }, dueDay: { $gte: period.from, $lte: period.to } } },
      { $group: { _id: { group: "$halaqa", status: "$status" }, count: { $sum: 1 } } },
    ]),
  ]);

  const perGroup = new Map(groups.map((g) => [String(g._id), {
    _id: g._id, name: g.name, program: g.program, teacher: g.teacher, supervisor: g.supervisor, deliveryMode: g.deliveryMode, active: g.active,
    enrollments: {}, sessions: 0, attendance: { present: 0, late: 0, absent: 0, excused: 0 }, homework: { total: 0, done: 0 },
  }]));
  sessions.forEach((s) => { const row = perGroup.get(String(s.halaqa)); if (row) row.sessions += 1; });
  const groupOfSession = new Map(sessions.map((s) => [String(s._id), String(s.halaqa)]));
  attendance.forEach(({ _id, count }) => { const row = perGroup.get(groupOfSession.get(String(_id.report))); if (row && row.attendance[_id.attendance] !== undefined) row.attendance[_id.attendance] += count; });
  homework.forEach(({ _id, count }) => {
    const row = perGroup.get(String(_id.group));
    if (!row) return;
    row.homework.total += count;
    if (_id.status === "done") row.homework.done += count;
  });
  const perProgram = new Map(programs.map((p) => [String(p._id), { _id: p._id, name: p.name, status: p.status, type: p.type?.name, deliveryMode: p.deliveryMode, enrollments: {}, groups: 0, sessions: 0 }]));
  const totals = Object.fromEntries(ENROLLMENT_STATUSES.map((s) => [s, 0]));
  enrollmentRows.forEach(({ _id, count }) => {
    totals[_id.status] += count;
    const program = perProgram.get(String(_id.program));
    if (program) program.enrollments[_id.status] = (program.enrollments[_id.status] || 0) + count;
    const group = _id.group && perGroup.get(String(_id.group));
    if (group) group.enrollments[_id.status] = (group.enrollments[_id.status] || 0) + count;
  });
  const groupList = [...perGroup.values()].map((row) => {
    const attended = row.attendance.present + row.attendance.late;
    const recorded = attended + row.attendance.absent + row.attendance.excused;
    return { ...row, attendanceRate: recorded ? Math.round((attended / recorded) * 100) : null, homeworkRate: row.homework.total ? Math.round((row.homework.done / row.homework.total) * 100) : null };
  });
  groupList.forEach((row) => { const p = perProgram.get(String(row.program)); if (p) { p.groups += 1; p.sessions += row.sessions; } });
  const programList = groupFiltered ? [...perProgram.values()].filter((p) => p.groups) : [...perProgram.values()];

  res.json({
    success: true,
    data: { period, filters: { status }, totals, programs: programList, groups: groupList },
  });
});

// ===== ولي الأمر =====
const publicProgram = (program, extra = {}) => ({
  _id: program._id,
  name: program.name,
  description: program.description || null,
  type: program.type?.name || null,
  image: program.image || null,
  audience: program.audience || null,
  goal: program.goal || null,
  deliveryMode: program.deliveryMode,
  startDate: program.startDate || null,
  endDate: program.endDate || null,
  status: program.status,
  requirements: program.requirements || null,
  objectives: program.plan?.objectives || [],
  ...extra,
});

// تسجيل الابن كما يراه ولي الأمر/الطالب: رابط الاجتماع فقط للملتحق في مجموعة أونلاين/مختلطة
const familyEnrollment = (item) => {
  const group = item.group;
  const online = group && group.deliveryMode && group.deliveryMode !== "in_person";
  return {
    _id: item._id,
    status: item.status,
    joinedAt: item.joinedAt || null,
    createdAt: item.createdAt,
    parentNote: item.parentNote || null,
    adminMessage: item.adminMessage || null,
    program: item.program ? publicProgram(item.program, { planProgress: planProgress(item.program.plan), units: (item.program.plan?.units || []).map((unit) => ({ title: unit.title, period: unit.period || null, done: Boolean(unit.completedAt) })) }) : null,
    group: group ? {
      _id: group._id,
      name: group.name,
      teacher: group.teacher?.name || null,
      days: effectiveDays(group),
      startTime: group.startTime || null,
      location: group.location || null,
      deliveryMode: group.deliveryMode || "in_person",
      ...(online && item.status === "enrolled" && group.meetingLink ? { meetingLink: group.meetingLink } : {}),
    } : null,
  };
};

const FAMILY_POPULATE = [
  { path: "program", select: "name description type audience goal deliveryMode startDate endDate status requirements plan imageId", populate: { path: "type", select: "name" } },
  { path: "group", select: "name teacher days schedule startTime location deliveryMode meetingLink", populate: { path: "teacher", select: "name" } },
];

// GET /api/parent/programs — برامج الأبناء + البرامج المفتوحة للتسجيل
exports.parentPrograms = catchAsync(async (req, res) => {
  const children = await Student.find({ parent: req.user._id, active: true }).select("fullName").sort("fullName").lean();
  const [enrollments, open] = await Promise.all([
    Enrollment.find({ student: { $in: children.map((c) => c._id) }, status: { $ne: "rejected" } }).populate(FAMILY_POPULATE).sort("-createdAt").lean(),
    Program.find({ status: "open", parentRegistration: true }).populate("type", "name").sort("startDate name").lean(),
  ]);
  const rejected = await Enrollment.find({ student: { $in: children.map((c) => c._id) }, status: "rejected" }).populate(FAMILY_POPULATE).sort("-updatedAt").limit(20).lean();
  const statsFor = await programStats(open.map((p) => p._id));
  await withImages([...open, ...[...enrollments, ...rejected].map((item) => item.program)]);
  res.json({
    success: true,
    data: {
      children: children.map((child) => ({
        _id: child._id,
        fullName: child.fullName,
        enrollments: [...enrollments, ...rejected].filter((item) => String(item.student) === String(child._id)).map(familyEnrollment),
      })),
      open: open.map((program) => publicProgram(program, {
        full: Boolean(program.capacity && statsFor(program._id).seatsTaken >= program.capacity),
      })),
    },
  });
});

// POST /api/parent/programs/:id/requests { student, note }
exports.parentRequest = catchAsync(async (req, res) => {
  const program = await Program.findOne({ _id: assertObjectId(req.params.id, "البرنامج غير موجود"), status: "open", parentRegistration: true });
  if (!program) throw new AppError("البرنامج غير متاح للتسجيل", 404);
  const student = await Student.findOne({ _id: assertObjectId(req.body.student, "اختر الابن"), parent: req.user._id, active: true }).select("fullName");
  if (!student) throw new AppError("الابن غير موجود أو غير مرتبط بحسابك", 404);
  const note = text(req.body.note, 500, "الملاحظة");
  if (await Enrollment.exists({ student: student._id, program: program._id, open: true })) throw new AppError("ابنك مسجل أو له طلب قائم في هذا البرنامج", 409);
  let enrollment;
  try {
    enrollment = await Enrollment.create({
      student: student._id, program: program._id, status: "requested", source: "parent", requestedBy: req.user._id,
      parentNote: note || undefined,
      history: [historyEntry(req.user, "request", { to: "requested" })],
    });
  } catch (error) {
    if (error.code === 11000) throw new AppError("ابنك مسجل أو له طلب قائم في هذا البرنامج", 409);
    throw error;
  }
  const admins = await User.find({ role: "admin", active: true }).select("_id").lean();
  await notify(admins.map((admin) => ({
    user: admin._id, key: `enrollment:${enrollment._id}:requested`, type: "program",
    title: `طلب تسجيل جديد: ${student.fullName} في ${program.name}`, link: `/dashboard/programs/${program._id}`,
  })));
  await enrollment.populate(FAMILY_POPULATE);
  res.status(201).json({ success: true, message: "تم إرسال طلب التسجيل", data: familyEnrollment(enrollment.toObject()) });
});

async function ownedEnrollment(user, id) {
  const enrollment = await Enrollment.findById(assertObjectId(id, "الطلب غير موجود"));
  const owned = enrollment && await Student.exists({ _id: enrollment.student, parent: user._id, active: true });
  if (!owned) throw new AppError("الطلب غير موجود", 404);
  return enrollment;
}

// PATCH /api/parent/enrollments/:id { note } — رد ولي الأمر على طلب معلومات إضافية
exports.parentReply = catchAsync(async (req, res) => {
  const enrollment = await ownedEnrollment(req.user, req.params.id);
  if (!PENDING_STATUSES.includes(enrollment.status)) throw new AppError("لا يمكن تعديل الطلب بعد مراجعته", 400);
  const note = text(req.body.note, 500, "الرد");
  if (!note) throw new AppError("اكتب الرد", 400);
  enrollment.parentNote = note;
  const previous = enrollment.status;
  enrollment.status = "requested";
  enrollment.history.push(historyEntry(req.user, "parent_reply", { from: previous, to: "requested", note }));
  await enrollment.save();
  res.json({ success: true, message: "تم إرسال الرد للإدارة" });
});

// POST /api/parent/enrollments/:id/cancel — سحب الطلب قبل قبوله
exports.parentCancel = catchAsync(async (req, res) => {
  const enrollment = await ownedEnrollment(req.user, req.params.id);
  if (!PENDING_STATUSES.includes(enrollment.status)) throw new AppError("لا يمكن سحب الطلب بعد قبوله — تواصل مع الإدارة", 400);
  enrollment.history.push(historyEntry(req.user, "cancel", { from: enrollment.status, to: "withdrawn" }));
  enrollment.status = "withdrawn";
  await enrollment.save();
  res.json({ success: true, message: "تم سحب الطلب" });
});

// ===== الطالب =====
// GET /api/student/programs — برامجه فقط
exports.studentPrograms = catchAsync(async (req, res) => {
  const student = await Student.findOne({ userAccount: req.user._id, active: true }).select("_id");
  if (!student) throw new AppError("لا يوجد ملف طالب نشط مرتبط بهذا الحساب. تواصل مع إدارة المركز.", 403);
  const enrollments = await Enrollment.find({ student: student._id, status: { $in: ["awaiting_group", "enrolled", "suspended", "completed"] } })
    .populate(FAMILY_POPULATE).sort("-createdAt").lean();
  await withImages(enrollments.map((item) => item.program));
  res.json({ success: true, data: enrollments.map((item) => {
    const view = familyEnrollment(item);
    delete view.parentNote;
    delete view.adminMessage;
    return view;
  }) });
});

exports.helpers = { assertStatusDates, evaluateAction, programFilterFor };

// ===== مشاركة المعلمين والمشرفين في البرامج التدريبية (Phase 06.3) =====
// تُخزن في contextualMembers بالدور participant — منفصلة تمامًا عن تسجيل الطلاب (Enrollment).
const STAFF_AUDIENCE = { teacher: ["teacher", "all"], supervisor: ["supervisor", "all"] };
const MEMBER_STATUSES = ["enrolled", "completed", "withdrawn"];
const memberView = (m) => ({
  _id: m._id, user: m.user?._id ? { _id: m.user._id, name: m.user.name, role: m.user.role } : m.user, role: m.role,
  status: m.status || "enrolled", progress: m.progress || 0, enrolledAt: m.enrolledAt || null, completedAt: m.completedAt || null, outcome: m.outcome || null, required: Boolean(m.required),
});

// GET /api/programs/my-training — البرامج التي يشارك فيها المعلم/المشرف كمتدرب
exports.myTraining = catchAsync(async (req, res) => {
  const programs = await Program.find({ contextualMembers: { $elemMatch: { user: req.user._id, role: "participant" } } })
    .select("name description goal type status deliveryMode startDate endDate contextualMembers audiences imageId").populate("type", "name").sort("-createdAt").lean();
  await withImages(programs);
  res.json({
    success: true,
    data: programs.map((p) => {
      const me = p.contextualMembers.find((m) => String(m.user) === String(req.user._id) && m.role === "participant");
      return { _id: p._id, name: p.name, image: p.image, description: p.description, goal: p.goal, type: p.type, status: p.status, deliveryMode: p.deliveryMode, startDate: p.startDate, endDate: p.endDate, membership: memberView(me) };
    }),
  });
});

// POST /api/programs/:id/participants { users: [userId] } — الإدارة فقط. البرنامج يجب أن يستهدف دور المستخدم.
exports.addParticipants = catchAsync(async (req, res) => {
  const program = await Program.findById(assertObjectId(req.params.id, "البرنامج غير موجود"));
  if (!program) throw new AppError("البرنامج غير موجود", 404);
  const ids = [...new Set((Array.isArray(req.body?.users) ? req.body.users : []).map((id) => assertObjectId(String(id), "المشارك غير صحيح")))];
  if (!ids.length || ids.length > 200) throw new AppError("اختر مشاركًا واحدًا على الأقل", 400);
  const users = await User.find({ _id: { $in: ids }, active: true, role: { $in: ["teacher", "supervisor"] } }).select("name role").lean();
  if (users.length !== ids.length) throw new AppError("يمكن تسجيل المعلمين والمشرفين النشطين فقط", 400);
  const audiences = program.audiences || [];
  const blocked = users.find((u) => !STAFF_AUDIENCE[u.role].some((a) => audiences.includes(a)));
  if (blocked) throw new AppError(`البرنامج لا يستهدف ${blocked.role === "teacher" ? "المعلمين" : "المشرفين"} — حدّث الفئات المستهدفة أولًا`, 400);
  const added = []; const addedIds = [];
  for (const u of users) {
    const existing = program.contextualMembers.find((m) => String(m.user) === String(u._id) && m.role === "participant");
    if (existing && existing.status !== "withdrawn") continue;
    if (existing) { existing.status = "enrolled"; existing.completedAt = undefined; existing.enrolledAt = new Date(); }
    else program.contextualMembers.push({ user: u._id, role: "participant", status: "enrolled", enrolledAt: new Date(), progress: 0 });
    added.push(u.name); addedIds.push(u._id);
  }
  await program.save();
  // إشعار المتدربين المسجلين حديثًا فقط (المفتاح يتضمن لحظة التسجيل فإعادة الإرسال لا تكرر الإشعار)
  const stamp = Date.now();
  await notify(addedIds.map((id) => ({ user: id, type: 'training', key: `training:enrolled:${program._id}:${id}:${stamp}`, title: 'تم تسجيلك في برنامج تدريبي', body: program.name, link: '/dashboard/education?tab=development' })));
  if (added.length) {
    await audit.record(req.user, { action: "program.participants", entity: { type: "program", id: program._id, label: program.name }, summary: `تسجيل ${added.length} من الموظفين في ${program.name}`, meta: { added } });
  }
  await program.populate({ path: "contextualMembers.user", select: "name role active" });
  res.status(201).json({ success: true, data: program.contextualMembers.filter((m) => m.role === "participant").map(memberView), added: added.length });
});

// PATCH /api/programs/:id/participants/:memberId { progress?, status?, outcome?: { rating?, notes? } } — الإدارة فقط
exports.updateParticipant = catchAsync(async (req, res) => {
  const program = await Program.findById(assertObjectId(req.params.id, "البرنامج غير موجود"));
  if (!program) throw new AppError("البرنامج غير موجود", 404);
  const member = program.contextualMembers.id(assertObjectId(req.params.memberId, "المشارك غير موجود"));
  if (!member || member.role !== "participant") throw new AppError("المشارك غير موجود", 404);
  const b = req.body || {};
  const before = { status: member.status, progress: member.progress, outcome: member.outcome ? { rating: member.outcome.rating, notes: member.outcome.notes } : null };
  if (b.progress !== undefined) {
    const n = Number(b.progress);
    if (!Number.isInteger(n) || n < 0 || n > 100) throw new AppError("نسبة التقدم من 0 إلى 100", 400);
    member.progress = n;
  }
  if (b.status !== undefined) {
    if (!MEMBER_STATUSES.includes(b.status)) throw new AppError("حالة المشاركة غير صحيحة", 400);
    member.status = b.status;
    member.completedAt = b.status === "completed" ? (member.completedAt || new Date()) : undefined;
    if (b.status === "completed" && b.progress === undefined) member.progress = 100;
  }
  if (b.outcome !== undefined) {
    const o = b.outcome || {};
    const rating = o.rating === null || o.rating === undefined || o.rating === "" ? undefined : Number(o.rating);
    if (rating !== undefined && (!Number.isInteger(rating) || rating < 1 || rating > 5)) throw new AppError("تقييم النتيجة من 1 إلى 5", 400);
    const notes = typeof o.notes === "string" ? o.notes.trim().slice(0, 500) : undefined;
    member.outcome = { rating, notes: notes || undefined };
  }
  const becameComplete = before.status !== "completed" && member.status === "completed";
  await program.save();
  if (becameComplete) require("../utils/automationEngine").emit("training.completed", { program: program._id, member: member._id, user: member.user });
  if (becameComplete) await notify([{ user: member.user, type: 'training', key: `training:completed:${program._id}:${member._id}`, title: 'أتممت البرنامج التدريبي', body: program.name, link: '/dashboard/education?tab=development' }]);
  await audit.record(req.user, {
    action: "program.participant", entity: { type: "program", id: program._id, label: program.name }, summary: `تحديث مشاركة متدرب في ${program.name}`,
    changes: audit.diff(before, { status: member.status, progress: member.progress, outcome: member.outcome ? { rating: member.outcome.rating, notes: member.outcome.notes } : null }, ["status", "progress", "outcome"]),
  });
  await program.populate({ path: "contextualMembers.user", select: "name role active" });
  res.json({ success: true, data: memberView(program.contextualMembers.id(member._id)) });
});
