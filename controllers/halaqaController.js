const Halaqa = require("../models/halaqaModel");
const User = require("../models/userModel");
const Student = require("../models/studentModel");
const HalaqaReport = require("../models/halaqaReportModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { syncHalaqaRoomSafe } = require("./chatController");
const { escapeRegex } = require("../utils/accounts");
const { assertObjectId } = require("../utils/validation");
const { halaqaFilterFor } = require("../utils/scope");
const { effectiveDays, normalizeDays } = require("../utils/schedule");
const audit = require("../utils/audit");
const onlineHalaqas = require("../utils/onlineHalaqas");
const Enrollment = require("../models/enrollmentModel");
const { enrolledCounts, parseMeetingLink } = require("../utils/enrollment");

const HALAQA_AUDIT_FIELDS = ["name", "teacher", "supervisor", "active", "days", "startTime", "location", "deliveryMode", "capacity"];
function halaqaAction(changes) {
  const fields = changes.map((item) => item.field);
  if (fields.includes("teacher")) return "halaqa.teacher_change";
  if (fields.includes("supervisor")) return "halaqa.supervisor_change";
  if (fields.includes("active")) return "halaqa.status";
  return "halaqa.update";
}

const HALAQA_FIELDS = ["name", "teacher", "supervisor", "schedule", "days", "startTime", "location", "active", "deliveryMode", "meetingLink", "capacity"];

const pick = (body, fields) => fields.reduce((result, field) => {
  if (body[field] !== undefined) result[field] = body[field];
  return result;
}, {});

const ensureTeacher = async (teacherId) => {
  const teacher = await User.findOne({ _id: assertObjectId(teacherId, "حساب المعلم غير صحيح"), role: "teacher" });
  if (!teacher) throw new AppError("حساب المعلم غير صحيح", 400);
  return teacher;
};

const ensureSupervisor = async (supervisorId) => {
  if (supervisorId === null || supervisorId === "") return null;
  const supervisor = await User.findOne({ _id: assertObjectId(supervisorId, "حساب المشرف غير صحيح"), role: "supervisor" });
  if (!supervisor) throw new AppError("حساب المشرف غير صحيح", 400);
  return supervisor._id;
};

const normalizeSchedule = (updates) => {
  if (typeof updates.schedule === "string") {
    updates.schedule = updates.schedule.split(/[،,\n]/).map((item) => item.trim()).filter(Boolean);
  }
  if (updates.days !== undefined) {
    const days = normalizeDays(updates.days);
    if (days === null) throw new AppError("أيام الحلقة غير صحيحة", 400);
    updates.days = days;
  }
  if (updates.startTime === "" || updates.startTime === null) updates.startTime = undefined;
  if (updates.meetingLink !== undefined) updates.meetingLink = parseMeetingLink(updates.meetingLink) || undefined;
  if (updates.capacity === "" || updates.capacity === null) updates.capacity = undefined;
  return updates;
};

// رقم هاتف المعلم يظهر للإدارة فقط
const teacherFields = (user) => (user.role === "admin" ? "name phone active" : "name");
const withComputed = (halaqa) => ({ ...halaqa, effectiveDays: effectiveDays(halaqa) });

// عدد الطلاب النشطين وآخر تقرير لكل حلقة
const halaqaStats = async (halaqaIds) => {
  const [counts, reports, enrolledFor] = await Promise.all([
    Student.aggregate([
      { $match: { halaqa: { $in: halaqaIds }, active: true } },
      { $group: { _id: "$halaqa", count: { $sum: 1 } } },
    ]),
    HalaqaReport.aggregate([
      { $match: { halaqa: { $in: halaqaIds } } },
      { $group: { _id: "$halaqa", lastReportDate: { $max: "$date" } } },
    ]),
    enrolledCounts(halaqaIds),
  ]);
  const countMap = new Map(counts.map((item) => [String(item._id), item.count]));
  const reportMap = new Map(reports.map((item) => [String(item._id), item.lastReportDate]));
  return (id) => ({
    // طلاب الحلقة التقليديون + الملتحقون بها كمجموعة برنامج
    studentsCount: (countMap.get(String(id)) || 0) + enrolledFor(id),
    lastReportDate: reportMap.get(String(id)) || null,
  });
};

// GET /api/halaqas?keyword=&active=true|false&teacher=<id>
exports.getHalaqas = catchAsync(async (req, res) => {
  const filter = { ...halaqaFilterFor(req.user) };
  if (typeof req.query.keyword === "string" && req.query.keyword.trim()) filter.name = { $regex: escapeRegex(req.query.keyword.trim()), $options: "i" };
  if (req.query.active === "true" || req.query.active === "false") filter.active = req.query.active === "true";
  // مجموعات البرامج تُدار من صفحة البرنامج؛ قائمة حلقات الإدارة تعرض الحلقات التقليدية افتراضيًا
  if (typeof req.query.program === "string" && req.query.program) {
    filter.program = req.query.program === "none" ? null : assertObjectId(req.query.program, "البرنامج غير صحيح");
  } else if (req.user.role === "admin" && req.query.includeGroups !== "true") {
    filter.program = null;
  }
  if (typeof req.query.teacher === "string" && req.query.teacher && req.user.role === "admin") {
    filter.teacher = assertObjectId(req.query.teacher, "حساب المعلم غير صحيح");
  }
  if (typeof req.query.supervisor === "string" && req.query.supervisor && req.user.role === "admin") {
    filter.supervisor = req.query.supervisor === "none" ? null : assertObjectId(req.query.supervisor, "حساب المشرف غير صحيح");
  }

  const halaqas = await Halaqa.find(filter).populate("teacher", teacherFields(req.user)).populate("supervisor", "name").populate("program", "name status").sort("name");
  const statsFor = await halaqaStats(halaqas.map((item) => item._id));
  const data = halaqas.map((item) => ({ ...withComputed(item.toObject()), ...statsFor(item._id) }));
  res.json({ success: true, results: data.length, data });
});

exports.getHalaqa = catchAsync(async (req, res) => {
  const filter = { _id: assertObjectId(req.params.id), ...halaqaFilterFor(req.user) };
  const halaqa = await Halaqa.findOne(filter).populate("teacher", teacherFields(req.user)).populate("supervisor", "name").populate("program", "name status deliveryMode");
  if (!halaqa) throw new AppError("الحلقة غير موجودة أو ليس لديك صلاحية", 404);

  const [statsFor, students, enrollments] = await Promise.all([
    halaqaStats([halaqa._id]),
    Student.find({ halaqa: halaqa._id }).select("fullName age gender active memorizedJuz level").sort("fullName"),
    halaqa.program ? Enrollment.find({ group: halaqa._id, status: { $in: ["enrolled", "suspended"] } })
      .populate("student", "fullName age gender active memorizedJuz level").lean() : [],
  ]);
  // مجموعة برنامج: الطلاب هم الملتحقون بها (الموقوف يظهر غير نشط في المجموعة)
  const enrolledStudents = enrollments.filter((item) => item.student).map((item) => ({
    ...item.student,
    active: item.student.active && item.status === "enrolled",
    enrollmentStatus: item.status,
  }));
  const list = [...students.map((item) => item.toObject()), ...enrolledStudents]
    .sort((a, b) => a.fullName.localeCompare(b.fullName, "ar"));
  res.json({ success: true, data: { ...withComputed(halaqa.toObject()), ...statsFor(halaqa._id), students: list } });
});

exports.createHalaqa = catchAsync(async (req, res) => {
  await ensureTeacher(req.body.teacher);
  const values = normalizeSchedule(pick(req.body, HALAQA_FIELDS));
  if (values.supervisor !== undefined) values.supervisor = await ensureSupervisor(values.supervisor);
  const halaqa = await Halaqa.create(values);
  await audit.record(req.user, {
    action: "halaqa.create",
    entity: { type: "halaqa", id: halaqa._id, label: halaqa.name },
    summary: `إنشاء الحلقة ${halaqa.name}`,
    meta: { teacher: halaqa.teacher, supervisor: halaqa.supervisor },
  });
  // غرفة محادثة الحلقة تُنشأ تلقائيًا (idempotent — لا تتكرر عند إعادة الحفظ)
  await syncHalaqaRoomSafe(halaqa._id);
  await onlineHalaqas.syncSafe(halaqa._id);
  await halaqa.populate([{ path: "teacher", select: "name phone" }, { path: "supervisor", select: "name" }]);
  res.status(201).json({ success: true, data: withComputed(halaqa.toObject()) });
});

exports.updateHalaqa = catchAsync(async (req, res) => {
  const updates = normalizeSchedule(pick(req.body, HALAQA_FIELDS));
  if (updates.teacher) await ensureTeacher(updates.teacher);
  if (updates.supervisor !== undefined) updates.supervisor = await ensureSupervisor(updates.supervisor);
  const unset = {};
  ["startTime", "meetingLink", "capacity"].forEach((field) => {
    if (field in updates && updates[field] === undefined) { delete updates[field]; unset[field] = 1; }
  });
  const before = await Halaqa.findById(assertObjectId(req.params.id)).lean();
  if (!before) throw new AppError("الحلقة غير موجودة", 404);
  const halaqa = await Halaqa.findByIdAndUpdate(before._id, { ...updates, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, {
    returnDocument: "after",
    runValidators: true,
  }).populate("teacher", "name phone").populate("supervisor", "name");
  if (!halaqa) throw new AppError("الحلقة غير موجودة", 404);
  const after = { ...before, ...updates, ...Object.fromEntries(Object.keys(unset).map((field) => [field, null])) };
  const changes = audit.diff(before, after, HALAQA_AUDIT_FIELDS);
  if (changes.length) {
    await audit.record(req.user, {
      action: halaqaAction(changes),
      entity: { type: "halaqa", id: halaqa._id, label: halaqa.name },
      summary: `تعديل الحلقة ${halaqa.name}`,
      changes,
    });
  }
  await syncHalaqaRoomSafe(halaqa._id);
  await onlineHalaqas.syncSafe(halaqa._id);
  res.json({ success: true, data: withComputed(halaqa.toObject()) });
});
