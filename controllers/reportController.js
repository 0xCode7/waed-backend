const Halaqa = require("../models/halaqaModel");
const HalaqaReport = require("../models/halaqaReportModel");
const FollowUp = require("../models/studentFollowUpModel");
const Student = require("../models/studentModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { assertObjectId } = require("../utils/validation");
const { halaqaFieldScope } = require("../utils/scope");
const { dayOf, today } = require("../utils/dates");

// نطاق المعلم يُحسب من الحلقات المسندة له "حاليًا" (Halaqa.teacher)، وليس من المعلم المخزن وقت إنشاء التقرير.
// بكده المعلم السابق يفقد الوصول بعد نقل الحلقة، والمعلم الحالي يرى تاريخ حلقته.
// report.teacher يفضل كما هو لإسناد التقرير لمن سجّله (بيانات تاريخية).
const teacherHalaqaIds = async (user) => (await Halaqa.find({ teacher: user._id }).select("_id")).map((item) => item._id);

const readScope = (user) => halaqaFieldScope(user);

// التعديل: المعلم يعدّل فقط تقارير حلقاته الحالية التي سجلها هو (لا يعدّل سجل معلم سابق)
const writeScope = async (user) => (user.role === "teacher"
  ? { halaqa: { $in: await teacherHalaqaIds(user) }, teacher: user._id }
  : {});

const canUseHalaqa = async (user, halaqaId) => {
  const filter = { _id: assertObjectId(halaqaId, "الحلقة غير صحيحة") };
  if (user.role === "teacher") filter.teacher = user._id;
  return Halaqa.findOne(filter);
};

exports.getReports = catchAsync(async (req, res) => {
  const filter = await readScope(req.user);
  if (typeof req.query.halaqa === "string" && req.query.halaqa) {
    const halaqa = assertObjectId(req.query.halaqa, "الحلقة غير صحيحة");
    filter.halaqa = filter.halaqa ? { $in: filter.halaqa.$in.filter((id) => String(id) === halaqa) } : halaqa;
  }
  const reports = await HalaqaReport.find(filter)
    .populate("halaqa", "name")
    .populate("teacher", "name")
    .sort("-date");
  res.json({ success: true, results: reports.length, data: reports });
});

exports.getReport = catchAsync(async (req, res) => {
  const filter = { ...(await readScope(req.user)), _id: assertObjectId(req.params.id) };
  const report = await HalaqaReport.findOne(filter).populate("halaqa", "name").populate("teacher", "name");
  if (!report) throw new AppError("التقرير غير موجود أو ليس لديك صلاحية", 404);
  const followUps = await FollowUp.find({ report: report._id }).populate("student", "fullName");
  res.json({ success: true, data: { report, followUps } });
});

exports.createReport = catchAsync(async (req, res) => {
  const halaqa = await canUseHalaqa(req.user, req.body.halaqa);
  if (!halaqa) throw new AppError("الحلقة غير موجودة أو ليست تابعة لك", 403);
  const { date, generalTopic, generalNotes } = req.body;
  const parsed = new Date(date);
  if (!date || Number.isNaN(parsed.getTime())) throw new AppError("تاريخ الجلسة غير صحيح", 400);
  const day = dayOf(parsed);
  if (day > today()) throw new AppError("لا يمكن تسجيل جلسة بتاريخ لم يأتِ بعد", 400);
  // جلسة واحدة لكل حلقة في اليوم (نفس قاعدة /api/sessions)
  const existing = await HalaqaReport.findOne({ halaqa: halaqa._id, day }).select("_id");
  if (existing) throw new AppError("توجد جلسة مسجلة لهذه الحلقة في نفس اليوم", 409, "SESSION_EXISTS");
  const report = await HalaqaReport.create({
    day,
    halaqa: halaqa._id,
    // من سجّل الجلسة: المعلم نفسه، أو معلم الحلقة لو سجلتها الإدارة
    teacher: req.user.role === "teacher" ? req.user._id : halaqa.teacher,
    date,
    generalTopic,
    generalNotes,
  });
  res.status(201).json({ success: true, data: report });
});

exports.updateReport = catchAsync(async (req, res) => {
  const filter = { ...(await writeScope(req.user)), _id: assertObjectId(req.params.id) };
  const allowed = ["date", "generalTopic", "generalNotes"];
  const updates = {};
  allowed.forEach((field) => {
    if (req.body[field] !== undefined) updates[field] = req.body[field];
  });
  const report = await HalaqaReport.findOneAndUpdate(filter, updates, { returnDocument: "after", runValidators: true });
  if (!report) throw new AppError("التقرير غير موجود أو ليس لديك صلاحية", 404);
  res.json({ success: true, data: report });
});

const FOLLOW_UP_FIELDS = [
  "attendance", "newMemorization", "revision", "revisionJuz",
  "recitationRating", "behaviorRating", "homework", "teacherNotes",
];

exports.saveFollowUp = catchAsync(async (req, res) => {
  const reportFilter = { ...(await writeScope(req.user)), _id: assertObjectId(req.params.reportId) };
  const report = await HalaqaReport.findOne(reportFilter);
  if (!report) throw new AppError("التقرير غير موجود أو ليس لديك صلاحية", 404);

  const student = await Student.findOne({ _id: assertObjectId(req.body.student, "الطالب غير صحيح"), halaqa: report.halaqa });
  if (!student) throw new AppError("الطالب غير موجود في هذه الحلقة", 400);

  const updates = {};
  FOLLOW_UP_FIELDS.forEach((field) => {
    if (req.body[field] !== undefined) updates[field] = req.body[field];
  });
  const followUp = await FollowUp.findOneAndUpdate(
    { report: report._id, student: student._id },
    { ...updates, report: report._id, student: student._id },
    { returnDocument: "after", upsert: true, runValidators: true },
  );
  res.status(201).json({ success: true, data: followUp });
});
