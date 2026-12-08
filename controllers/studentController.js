const mongoose = require("mongoose");
const Student = require("../models/studentModel");
const User = require("../models/userModel");
const Halaqa = require("../models/halaqaModel");
const FollowUp = require("../models/studentFollowUpModel");
const Subscription = require("../models/subscriptionModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { generateTemporaryPassword, escapeRegex } = require("../utils/accounts");
const { parsePhone, assertObjectId } = require("../utils/validation");
const { computeStatus } = require("../utils/subscriptionStatus");
const { toParentFollowUp } = require("../utils/parentView");
const { scopedHalaqaIds } = require("../utils/scope");
const { studentRecords, staffRecord } = require("./educationController");

const STUDENT_FIELDS = ["fullName", "age", "gender", "halaqa", "active", "memorizedJuz", "level"];

const pick = (body, fields) => fields.reduce((result, field) => {
  if (body[field] !== undefined) result[field] = body[field];
  return result;
}, {});

// نطاق الطلاب لكل دور (يُطبق في كل استعلام قراءة)
const studentQueryFor = async (user) => {
  // ولي الأمر يرى أبناءه النشطين فقط (نفس منطق لوحة ولي الأمر)
  if (user.role === "parent") return { parent: user._id, active: true };
  // المعلم والمشرف: طلاب الحلقات المسندة لهم حاليًا
  if (user.role === "teacher" || user.role === "supervisor") return { halaqa: { $in: await scopedHalaqaIds(user) } };
  return {};
};

// بيانات ولي الأمر (الاسم والهاتف) للإدارة وولي الأمر نفسه فقط — لا تظهر للمعلم أو المشرف
const isStaffEducator = (user) => user.role === "teacher" || user.role === "supervisor";
const populateStudent = (query, user) => {
  const populated = query.populate({ path: "halaqa", select: "name teacher", populate: { path: "teacher", select: "name" } });
  return user && isStaffEducator(user) ? populated.select("-parent -userAccount") : populated.populate("parent", "name phone");
};

// آخر متابعة لكل طالب (استعلام واحد، بدون N+1) — آخر 180 يومًا
async function lastFollowUps(studentIds) {
  if (!studentIds.length) return new Map();
  const since = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000);
  const rows = await FollowUp.aggregate([
    { $match: { student: { $in: studentIds }, createdAt: { $gte: since } } },
    { $lookup: { from: "halaqareports", localField: "report", foreignField: "_id", as: "session", pipeline: [{ $project: { date: 1, day: 1, status: 1 } }] } },
    { $unwind: "$session" },
    { $sort: { "session.date": -1 } },
    { $group: { _id: "$student", record: { $first: "$$ROOT" } } },
  ]);
  return new Map(rows.map(({ _id, record }) => [String(_id), {
    day: record.session.day || record.session.date?.toISOString().slice(0, 10),
    sessionStatus: record.session.status || "completed",
    attendance: record.attendance,
    memorization: record.memorization || null,
    review: record.review || null,
    overallGrade: record.overallGrade || null,
  }]));
}

const ensureHalaqa = async (halaqaId) => {
  if (!halaqaId) return null;
  const halaqa = await Halaqa.findById(assertObjectId(halaqaId, "الحلقة غير صحيحة"));
  if (!halaqa) throw new AppError("الحلقة غير موجودة", 400);
  return halaqa;
};

// ولي الأمر: إما parent (id) أو parentPhone + parentName (بيتعمل حساب جديد لو مش موجود)
const resolveParent = async (body) => {
  if (body.parent) {
    const parent = await User.findOne({ _id: assertObjectId(body.parent, "حساب ولي الأمر غير صحيح"), role: "parent" });
    if (!parent) throw new AppError("حساب ولي الأمر غير صحيح", 400);
    return { parent, credentials: null };
  }

  const phone = parsePhone(body.parentPhone, "رقم هاتف ولي الأمر غير صحيح");

  const existing = await User.findOne({ phone });
  if (existing) {
    if (existing.role !== "parent") throw new AppError("هذا الرقم مسجل لحساب ليس ولي أمر", 400);
    return { parent: existing, credentials: null };
  }

  const name = typeof body.parentName === "string" ? body.parentName.trim() : "";
  if (name.length < 3) throw new AppError("اسم ولي الأمر مطلوب (3 أحرف على الأقل)", 400);
  const temporaryPassword = generateTemporaryPassword();
  const parent = new User({ name, phone, role: "parent" });
  parent.issueTemporaryPassword(temporaryPassword);
  await parent.save();
  return { parent, credentials: { name: parent.name, phone: parent.phone, temporaryPassword } };
};

// GET /api/students?keyword=&active=true|false&halaqa=<id>|none
exports.getStudents = catchAsync(async (req, res) => {
  const filter = await studentQueryFor(req.user);
  if (typeof req.query.keyword === "string" && req.query.keyword.trim()) filter.fullName = { $regex: escapeRegex(req.query.keyword.trim()), $options: "i" };
  if (req.query.active === "true" || req.query.active === "false") filter.active = req.query.active === "true";
  if (typeof req.query.halaqa === "string" && req.query.halaqa && req.user.role === "admin") {
    filter.halaqa = req.query.halaqa === "none" ? null : assertObjectId(req.query.halaqa, "الحلقة غير صحيحة");
  }
  // المعلم/المشرف: تصفية بحلقة من حلقاته فقط
  if (typeof req.query.halaqa === "string" && req.query.halaqa && isStaffEducator(req.user)) {
    const halaqaId = assertObjectId(req.query.halaqa, "الحلقة غير صحيحة");
    filter.halaqa = { $in: filter.halaqa.$in.filter((id) => String(id) === halaqaId) };
  }

  const students = await populateStudent(Student.find(filter), req.user).sort("fullName");

  let data = students.map((student) => student.toObject());
  if (isStaffEducator(req.user)) {
    const last = await lastFollowUps(students.map((item) => item._id));
    data = data.map((student) => ({ ...student, lastFollowUp: last.get(String(student._id)) || null }));
  }
  if (req.user.role === "admin") {
    const subscriptions = await Subscription.find({ student: { $in: students.map((item) => item._id) } });
    const statusByStudent = new Map(subscriptions.map((item) => [String(item.student), computeStatus(item)]));
    data = data.map((student) => ({ ...student, subscriptionStatus: statusByStudent.get(String(student._id)) || null }));
  }

  res.json({ success: true, results: data.length, data });
});

exports.getStudent = catchAsync(async (req, res) => {
  const filter = { ...(await studentQueryFor(req.user)), _id: assertObjectId(req.params.id) };
  const student = await populateStudent(Student.findOne(filter), req.user);
  if (!student) throw new AppError("الطالب غير موجود أو ليس لديك صلاحية", 404);
  res.json({ success: true, data: student });
});

exports.createStudent = catchAsync(async (req, res) => {
  await ensureHalaqa(req.body.halaqa);
  // نتحقق من بيانات الطالب قبل ما نعمل حساب ولي أمر جديد علشان ما يفضلش حساب يتيم
  const student = new Student({ ...pick(req.body, STUDENT_FIELDS), parent: new mongoose.Types.ObjectId() });
  await student.validate();
  const { parent, credentials } = await resolveParent(req.body);
  student.parent = parent._id;
  await student.save();
  res.status(201).json({
    success: true,
    data: await populateStudent(Student.findById(student._id)),
    parentCredentials: credentials,
  });
});

exports.updateStudent = catchAsync(async (req, res) => {
  assertObjectId(req.params.id);
  const updates = pick(req.body, STUDENT_FIELDS);
  if (updates.halaqa) await ensureHalaqa(updates.halaqa);
  if (updates.halaqa === "") updates.halaqa = null;
  if (req.body.parent || req.body.parentPhone) {
    updates.parent = (await resolveParent(req.body)).parent._id;
  }
  const student = await populateStudent(Student.findByIdAndUpdate(req.params.id, updates, {
    returnDocument: "after",
    runValidators: true,
  }));
  if (!student) throw new AppError("الطالب غير موجود", 404);
  res.json({ success: true, data: student });
});

// PATCH /api/students/:id/progress  (إدارة أو معلم الحلقة) — إجمالي المحفوظ والمستوى
// PATCH /api/students/:id/progress  (إدارة أو معلم الحلقة) — إجمالي المحفوظ والمستوى
exports.updateProgress = catchAsync(async (req, res) => {
  const updates = pick(req.body, ["memorizedJuz", "level"]);
  if (updates.level !== undefined && updates.level !== null && (typeof updates.level !== "string" || updates.level.length > 50)) {
    throw new AppError("المستوى غير صحيح", 400);
  }
  if (updates.memorizedJuz !== undefined && (typeof updates.memorizedJuz !== "number" || updates.memorizedJuz < 0 || updates.memorizedJuz > 30)) {
    throw new AppError("إجمالي المحفوظ يجب أن يكون من 0 إلى 30 جزءًا", 400);
  }
  const filter = { ...(await studentQueryFor(req.user)), _id: assertObjectId(req.params.id) };
  const student = await populateStudent(Student.findOneAndUpdate(filter, updates, {
    returnDocument: "after",
    runValidators: true,
  }), req.user);
  if (!student) throw new AppError("الطالب غير موجود أو ليس لديك صلاحية", 404);
  res.json({ success: true, data: student });
});

// GET /api/students/:id/follow-ups?page=&limit= — سجل المتابعة (الأحدث أولًا، مقسّم لصفحات)
// ولي الأمر: الجلسات المكتملة فقط وبالحقول المسموحة فقط. الطاقم التعليمي: السجل كامل مع الملاحظات الداخلية.
exports.getStudentFollowUps = catchAsync(async (req, res) => {
  const student = await Student.findOne({ ...(await studentQueryFor(req.user)), _id: assertObjectId(req.params.id) });
  if (!student) throw new AppError("الطالب غير موجود أو ليس لديك صلاحية", 404);
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 20, 1), 50);
  const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
  const isParent = req.user.role === "parent";
  const { total, items } = await studentRecords(student._id, { onlyCompleted: isParent, skip: (page - 1) * limit, limit });
  const data = isParent
    ? items.map((item) => toParentFollowUp({
      ...item,
      report: { day: item.session.day, generalTopic: item.session.generalTopic, halaqa: item.session.halaqa, teacher: item.session.teacher },
    }))
    : items.map(staffRecord);
  res.json({ success: true, results: data.length, total, page, pages: Math.ceil(total / limit), data });
});
