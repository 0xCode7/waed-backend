const Halaqa = require("../models/halaqaModel");
const HalaqaReport = require("../models/halaqaReportModel");
const FollowUp = require("../models/studentFollowUpModel");
const Student = require("../models/studentModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { assertObjectId } = require("../utils/validation");
const { halaqaFieldScope } = require("../utils/scope");
const { dayOf, today } = require("../utils/dates");
const audit = require("../utils/audit");
const { notify } = require("../utils/notify");
const automation = require("../utils/automationEngine");
const Setting = require("../models/settingModel");
const scoring = require("../utils/reportScoring");

// نطاق المعلم يُحسب من الحلقات المسندة له "حاليًا" (Halaqa.teacher)، وليس من المعلم المخزن وقت إنشاء التقرير.
// بكده المعلم السابق يفقد الوصول بعد نقل الحلقة، والمعلم الحالي يرى تاريخ حلقته.
// report.teacher يفضل كما هو لإسناد التقرير لمن سجّله (بيانات تاريخية).
const teacherHalaqaIds = async (user) => (await Halaqa.find({ teacher: user._id }).select("_id")).map((item) => item._id);

const readScope = (user) => halaqaFieldScope(user);

// التعديل: المعلم يعدّل فقط تقارير حلقاته الحالية التي سجلها هو (لا يعدّل سجل معلم سابق)
const writeScope = async (user) => {
  if (user.role !== "teacher") return { _id: null };
  return {
    halaqa: { $in: await teacherHalaqaIds(user) },
    $or: [{ createdBy: user._id }, { createdBy: null, teacher: user._id }, { createdBy: { $exists: false }, teacher: user._id }],
  };
};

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
    createdBy: req.user._id,
    date,
    generalTopic,
    generalNotes,
  });
  await audit.record(req.user, { action: "report.create", entity: { type: "halaqa_report", id: report._id }, summary: `إنشاء تقرير حلقة ليوم ${day}` });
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
  await audit.record(req.user, { action: "report.update", entity: { type: "halaqa_report", id: report._id }, summary: "تعديل تقرير المعلم", changes: Object.keys(updates).map((field) => ({ field })) });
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
  await audit.record(req.user, { action: "report.follow_up", entity: { type: "halaqa_report", id: report._id }, summary: "تحديث متابعة طالب في تقرير المعلم", meta: { student: student._id } });
  res.status(201).json({ success: true, data: followUp });
});

// الملاحظات الإدارية/الإشرافية منفصلة تمامًا عن متن تقرير المعلم.
exports.addReviewNote = catchAsync(async (req, res) => {
  const filter = { ...(await readScope(req.user)), _id: assertObjectId(req.params.id) };
  const report = await HalaqaReport.findOne(filter);
  if (!report) throw new AppError("التقرير غير موجود أو ليس لديك صلاحية", 404);
  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  if (!text || text.length > 1000) throw new AppError("الملاحظة مطلوبة وبحد أقصى 1000 حرف", 400);
  const requested = req.body?.requestCorrection === true;
  report.reviewNotes.push({ by: req.user._id, byName: req.user.name, kind: requested ? "correction_request" : req.user.role === "supervisor" ? "supervisory" : "administrative", text });
  if (requested) report.correctionStatus = "requested";
  await report.save();
  await audit.record(req.user, { action: requested ? "report.correction_request" : "report.review_note", entity: { type: "halaqa_report", id: report._id }, summary: requested ? "طلب تصحيح تقرير المعلم" : "إضافة ملاحظة مستقلة على التقرير" });
  // إشعار معلم الحلقة الحالي (وصاحب التقرير إن اختلف) — الطاقم فقط، ولا يصل لولي الأمر
  const halaqa = await Halaqa.findById(report.halaqa).select("teacher name").lean();
  const teachers = [...new Set([halaqa?.teacher, report.createdBy || report.teacher].filter(Boolean).map(String))];
  const note = report.reviewNotes[report.reviewNotes.length - 1];
  await notify(teachers.map((user) => ({
    user, type: "report_review", key: `report:review:${report._id}:${note._id || report.reviewNotes.length}:${user}`,
    title: requested ? `طلب تصحيح لتقرير ${halaqa?.name || "الحلقة"}` : `ملاحظة مراجعة على تقرير ${halaqa?.name || "الحلقة"}`,
    body: text, link: `/dashboard/sessions/${report._id}`,
  })));
  if (requested) automation.emit("report.correction_requested", { session: report._id, halaqa: report.halaqa, seq: report.reviewNotes.length });
  res.status(201).json({ success: true, data: { correctionStatus: report.correctionStatus, reviewNotes: report.reviewNotes } });
});

exports.resolveCorrection = catchAsync(async (req, res) => {
  const report = await HalaqaReport.findOne({ ...(await writeScope(req.user)), _id: assertObjectId(req.params.id), correctionStatus: "requested" });
  if (!report) throw new AppError("التقرير غير موجود أو لا يوجد طلب تصحيح صالح", 404);
  const response = typeof req.body?.response === "string" ? req.body.response.trim() : "";
  if (response.length > 1000) throw new AppError("الرد بحد أقصى 1000 حرف", 400);
  // من طلبوا التصحيح منذ آخر رد (لإشعارهم بإتمامه)
  const notes = report.reviewNotes || [];
  const lastResponse = notes.map((n) => n.kind).lastIndexOf("correction_response");
  const requesters = [...new Set(notes.slice(lastResponse + 1).filter((n) => n.kind === "correction_request").map((n) => String(n.by)))];
  report.reviewNotes.push({ by: req.user._id, byName: req.user.name, kind: "correction_response", text: response || "تم التصحيح" });
  report.correctionStatus = "resolved";
  await report.save();
  await audit.record(req.user, { action: "report.correction_resolved", entity: { type: "halaqa_report", id: report._id }, summary: "اعتماد إتمام تصحيح التقرير بواسطة صاحبه" });
  const halaqa = await Halaqa.findById(report.halaqa).select("name").lean();
  const responseNote = report.reviewNotes[report.reviewNotes.length - 1];
  await notify(requesters.map((user) => ({
    user, type: "report_review", key: `report:corrected:${report._id}:${responseNote._id || report.reviewNotes.length}:${user}`,
    title: `صُحّح تقرير ${halaqa?.name || "الحلقة"}`, body: response || "أكمل المعلم التصحيح المطلوب", link: `/dashboard/sessions/${report._id}`,
  })));
  automation.emit("report.corrected", { session: report._id, halaqa: report.halaqa, seq: report.reviewNotes.length });
  res.json({ success: true, data: { correctionStatus: report.correctionStatus, reviewNotes: report.reviewNotes } });
});


// ===== درجات التقرير التعليمي (Phase 07) =====
const scoringView = (s) => ({
  current: s.current, visibleToFamily: s.visibleToFamily, versions: s.versions.map((v) => ({ version: v.version, effectiveFrom: v.effectiveFrom, byName: v.byName })),
  defaults: scoring.DEFAULT, labels: scoring.LABELS, deductionLabels: scoring.DEDUCTION_LABELS,
});
// GET /api/reports/scoring — للطاقم (عرض شرح الدرجة)
exports.getScoring = catchAsync(async (req, res) => res.json({ success: true, data: scoringView(await scoring.loadScoring()) }));
// PUT /api/reports/scoring { weights, deductions, maxDeduction, min, max, visibleToFamily } — الإدارة؛ كل تغيير إصدار جديد يسري من الآن
exports.updateScoring = catchAsync(async (req, res) => {
  const body = req.body || {};
  const current = await scoring.loadScoring();
  let next = null;
  if (body.weights || body.deductions || body.min !== undefined || body.max !== undefined || body.maxDeduction !== undefined) {
    try { next = scoring.normalize({ ...current.current, ...body, weights: { ...current.current.weights, ...(body.weights || {}) }, deductions: { ...current.current.deductions, ...(body.deductions || {}) } }); } catch (error) { throw new AppError(error.message, 400); }
  }
  const versions = [...current.versions];
  if (next) versions.push({ ...next, version: (versions[versions.length - 1]?.version || 0) + 1, effectiveFrom: new Date(), by: req.user._id, byName: req.user.name });
  const visibleToFamily = body.visibleToFamily === undefined ? current.visibleToFamily : body.visibleToFamily === true;
  await Setting.findOneAndUpdate({ key: scoring.KEY }, { value: { versions, visibleToFamily }, updatedBy: req.user._id }, { upsert: true });
  await audit.record(req.user, {
    action: "report.scoring", entity: { type: "setting", label: "درجات التقرير التعليمي" }, summary: next ? `إصدار جديد لأوزان درجات التقرير (${versions[versions.length - 1].version})` : "تعديل ظهور الدرجات للأسرة",
    changes: audit.diff({ ...current.current, visibleToFamily: current.visibleToFamily }, { ...(next || current.current), visibleToFamily }, ["weights", "deductions", "maxDeduction", "min", "max", "visibleToFamily"]),
  });
  res.json({ success: true, message: "تم حفظ إعدادات الدرجات", data: scoringView(await scoring.loadScoring()) });
});
