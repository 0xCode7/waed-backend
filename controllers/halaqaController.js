const Halaqa = require("../models/halaqaModel");
const User = require("../models/userModel");
const Student = require("../models/studentModel");
const HalaqaReport = require("../models/halaqaReportModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { escapeRegex } = require("../utils/accounts");
const { assertObjectId } = require("../utils/validation");

const HALAQA_FIELDS = ["name", "teacher", "schedule", "location", "active"];

const pick = (body, fields) => fields.reduce((result, field) => {
  if (body[field] !== undefined) result[field] = body[field];
  return result;
}, {});

const ensureTeacher = async (teacherId) => {
  const teacher = await User.findOne({ _id: assertObjectId(teacherId, "حساب المعلم غير صحيح"), role: "teacher" });
  if (!teacher) throw new AppError("حساب المعلم غير صحيح", 400);
  return teacher;
};

const normalizeSchedule = (updates) => {
  if (typeof updates.schedule === "string") {
    updates.schedule = updates.schedule.split(/[،,\n]/).map((item) => item.trim()).filter(Boolean);
  }
  return updates;
};

// عدد الطلاب النشطين وآخر تقرير لكل حلقة
const halaqaStats = async (halaqaIds) => {
  const [counts, reports] = await Promise.all([
    Student.aggregate([
      { $match: { halaqa: { $in: halaqaIds }, active: true } },
      { $group: { _id: "$halaqa", count: { $sum: 1 } } },
    ]),
    HalaqaReport.aggregate([
      { $match: { halaqa: { $in: halaqaIds } } },
      { $group: { _id: "$halaqa", lastReportDate: { $max: "$date" } } },
    ]),
  ]);
  const countMap = new Map(counts.map((item) => [String(item._id), item.count]));
  const reportMap = new Map(reports.map((item) => [String(item._id), item.lastReportDate]));
  return (id) => ({
    studentsCount: countMap.get(String(id)) || 0,
    lastReportDate: reportMap.get(String(id)) || null,
  });
};

// GET /api/halaqas?keyword=&active=true|false&teacher=<id>
exports.getHalaqas = catchAsync(async (req, res) => {
  const filter = req.user.role === "teacher" ? { teacher: req.user._id } : {};
  if (typeof req.query.keyword === "string" && req.query.keyword.trim()) filter.name = { $regex: escapeRegex(req.query.keyword.trim()), $options: "i" };
  if (req.query.active === "true" || req.query.active === "false") filter.active = req.query.active === "true";
  if (typeof req.query.teacher === "string" && req.query.teacher && req.user.role === "admin") {
    filter.teacher = assertObjectId(req.query.teacher, "حساب المعلم غير صحيح");
  }

  const halaqas = await Halaqa.find(filter).populate("teacher", "name phone").sort("name");
  const statsFor = await halaqaStats(halaqas.map((item) => item._id));
  const data = halaqas.map((item) => ({ ...item.toObject(), ...statsFor(item._id) }));
  res.json({ success: true, results: data.length, data });
});

exports.getHalaqa = catchAsync(async (req, res) => {
  const filter = { _id: assertObjectId(req.params.id) };
  if (req.user.role === "teacher") filter.teacher = req.user._id;
  const halaqa = await Halaqa.findOne(filter).populate("teacher", "name phone");
  if (!halaqa) throw new AppError("الحلقة غير موجودة أو ليس لديك صلاحية", 404);

  const [statsFor, students] = await Promise.all([
    halaqaStats([halaqa._id]),
    Student.find({ halaqa: halaqa._id }).select("fullName age gender active memorizedJuz level").sort("fullName"),
  ]);
  res.json({ success: true, data: { ...halaqa.toObject(), ...statsFor(halaqa._id), students } });
});

exports.createHalaqa = catchAsync(async (req, res) => {
  await ensureTeacher(req.body.teacher);
  const halaqa = await Halaqa.create(normalizeSchedule(pick(req.body, HALAQA_FIELDS)));
  res.status(201).json({ success: true, data: await halaqa.populate("teacher", "name phone") });
});

exports.updateHalaqa = catchAsync(async (req, res) => {
  const updates = normalizeSchedule(pick(req.body, HALAQA_FIELDS));
  if (updates.teacher) await ensureTeacher(updates.teacher);
  const halaqa = await Halaqa.findByIdAndUpdate(assertObjectId(req.params.id), updates, {
    returnDocument: "after",
    runValidators: true,
  }).populate("teacher", "name phone");
  if (!halaqa) throw new AppError("الحلقة غير موجودة", 404);
  res.json({ success: true, data: halaqa });
});
