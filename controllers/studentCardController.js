// كارت الطالب (للطاقم فقط): الصورة + سجل المشاكل والشكاوى + ملخص الحضور منذ التحاقه.
// صور الأولاد تُعرض أيضًا لأولياء أمور طلاب نفس الحلقة (لبطاقة «أول الحاضرين» في غرفة الحلقة). صور البنات لا.
const Student = require("../models/studentModel");
const FollowUp = require("../models/studentFollowUpModel");
const StudentIncident = require("../models/studentIncidentModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const audit = require("../utils/audit");
const storage = require("../utils/chatStorage");
const { sniff, MB } = require("../utils/fileType");
const { assertObjectId } = require("../utils/validation");
const { isValidDay, today } = require("../utils/dates");
const { _studentQueryFor: studentQueryFor } = require("./studentController");

const PHOTO_MAX = 3 * MB;
const STAFF = ["admin", "teacher", "supervisor"];

async function staffStudent(user, id) {
  if (!STAFF.includes(user.role)) throw new AppError("كارت الطالب للطاقم فقط", 403);
  const student = await Student.findOne({ ...(await studentQueryFor(user)), _id: assertObjectId(id) });
  if (!student) throw new AppError("الطالب غير موجود أو ليس لديك صلاحية", 404);
  return student;
}

function parseIncident(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.kind !== undefined) {
    if (!StudentIncident.INCIDENT_KINDS.includes(body.kind)) throw new AppError("اختر نوع المشكلة", 400);
    out.kind = body.kind;
  }
  if (!partial || body.day !== undefined) {
    const day = body.day || today();
    if (!isValidDay(day) || day > today()) throw new AppError("التاريخ غير صحيح", 400);
    out.day = day;
  }
  if (!partial || body.description !== undefined) {
    const text = typeof body.description === "string" ? body.description.trim() : "";
    if (!text) throw new AppError("اكتب وصف المشكلة", 400);
    if (text.length > 1000) throw new AppError("الوصف أطول من 1000 حرف", 400);
    out.description = text;
  }
  if (body.action !== undefined) {
    if (body.action !== null && typeof body.action !== "string") throw new AppError("الإجراء غير صحيح", 400);
    const action = (body.action || "").trim();
    if (action.length > 500) throw new AppError("الإجراء أطول من 500 حرف", 400);
    out.action = action || undefined;
  }
  return out;
}

const incidentView = (item, user) => ({
  id: item._id, kind: item.kind, day: item.day, description: item.description, action: item.action || null,
  source: item.source, createdByName: item.createdByName || null, createdAt: item.createdAt,
  // الحذف: الإدارة أو من أضاف السجل، وسجلات تقييم الجلسة تُدار من الجلسة نفسها
  canDelete: item.source !== "daily_evaluation" && (user.role === "admin" || String(item.createdBy) === String(user._id)),
});

// GET /api/students/:id/card
exports.getCard = catchAsync(async (req, res) => {
  const student = await staffStudent(req.user, req.params.id);
  const [incidents, attendance] = await Promise.all([
    StudentIncident.find({ student: student._id }).sort({ day: -1, createdAt: -1 }).limit(300).lean(),
    FollowUp.aggregate([
      { $match: { student: student._id } },
      { $group: { _id: "$attendance", count: { $sum: 1 } } },
    ]),
  ]);
  await student.populate({ path: "halaqa", select: "name" });
  const counts = Object.fromEntries(attendance.map((item) => [item._id, item.count]));
  res.json({
    success: true,
    data: {
      student: {
        id: student._id, fullName: student.fullName, age: student.age, active: student.active,
        halaqa: student.halaqa ? { id: student.halaqa._id, name: student.halaqa.name } : null,
        photoVersion: student.photoVersion || null, joinedAt: student.createdAt,
      },
      attendance: { present: counts.present || 0, late: counts.late || 0, absent: counts.absent || 0, excused: counts.excused || 0 },
      incidents: incidents.map((item) => incidentView(item, req.user)),
      canUploadPhoto: req.user.role === "admin",
    },
  });
});

// POST /api/students/:id/incidents
exports.addIncident = catchAsync(async (req, res) => {
  const student = await staffStudent(req.user, req.params.id);
  const data = parseIncident(req.body || {});
  const incident = await StudentIncident.create({
    ...data, student: student._id, halaqa: student.halaqa || null, source: "manual",
    createdBy: req.user._id, createdByName: req.user.name,
  });
  res.status(201).json({ success: true, data: incidentView(incident, req.user) });
});

async function ownIncident(req) {
  const student = await staffStudent(req.user, req.params.id);
  const incident = await StudentIncident.findOne({ _id: assertObjectId(req.params.incidentId), student: student._id });
  if (!incident) throw new AppError("السجل غير موجود", 404);
  // التعديل والحذف: الإدارة، أو من أضاف السجل
  if (req.user.role !== "admin" && String(incident.createdBy) !== String(req.user._id)) throw new AppError("تعديل هذا السجل للإدارة أو لمن أضافه فقط", 403);
  return { student, incident };
}

// PATCH /api/students/:id/incidents/:incidentId — سجلات ملاحظة السلوك التلقائية: الإجراء فقط
exports.updateIncident = catchAsync(async (req, res) => {
  const { incident } = await ownIncident(req);
  const data = parseIncident(req.body || {}, { partial: true });
  if (incident.source === "daily_evaluation") {
    if (Object.keys(data).some((key) => key !== "action")) throw new AppError("هذا السجل من تقييم الجلسة: عدّل ملاحظة السلوك من الجلسة نفسها", 400);
  }
  Object.assign(incident, data);
  if (data.action === undefined && "action" in (req.body || {})) incident.action = undefined;
  await incident.save();
  res.json({ success: true, data: incidentView(incident, req.user) });
});

// DELETE /api/students/:id/incidents/:incidentId
exports.deleteIncident = catchAsync(async (req, res) => {
  const { student, incident } = await ownIncident(req);
  if (incident.source === "daily_evaluation") throw new AppError("هذا السجل من تقييم الجلسة: احذف ملاحظة السلوك من الجلسة نفسها", 400);
  await incident.deleteOne();
  await audit.record(req.user, {
    action: "student.incident_delete", entity: { type: "student", id: student._id, label: student.fullName },
    summary: `حذف سجل من كارت ${student.fullName}`,
  });
  res.json({ success: true, data: { id: incident._id, deleted: true } });
});

// رفع/حذف الصورة: الإدارة لأي طالب، وولي الأمر لابنه بس (الأولاد؛ كروت البنات من غير صور)
async function photoStudent(user, id, fields) {
  const filter = { _id: assertObjectId(id), ...(user.role === "parent" ? { parent: user._id, active: true } : {}) };
  const student = await Student.findOne(filter).select(fields);
  if (!student) throw new AppError("الطالب غير موجود", 404);
  if (user.role === "parent" && student.gender !== "male") throw new AppError("إضافة الصورة متاحة للأولاد فقط", 403);
  return student;
}

// PUT /api/students/:id/photo — جسم الطلب هو الصورة نفسها
exports.uploadPhoto = catchAsync(async (req, res) => {
  if (!storage.enabled()) throw new AppError("رفع الملفات غير مفعّل حاليًا على الخادم", 503);
  const student = await photoStudent(req.user, req.params.id, "+photo fullName gender photoVersion");
  const buffer = req.body;
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new AppError("الصورة فارغة", 400);
  if (buffer.length > PHOTO_MAX) throw new AppError("حجم الصورة أكبر من 3 ميجابايت", 413);
  const type = sniff(buffer);
  if (!type || !["image/jpeg", "image/png", "image/webp"].includes(type.mime)) throw new AppError("الصورة لازم تكون JPG أو PNG أو WEBP", 415);
  const key = await storage.save(buffer);
  const old = student.photo?.key;
  student.photo = { key, mime: type.mime, size: buffer.length };
  student.photoVersion = Date.now();
  await student.save();
  if (old) await storage.remove(old).catch(() => null);
  await audit.record(req.user, {
    action: "student.photo", entity: { type: "student", id: student._id, label: student.fullName }, summary: `رفع صورة ${student.fullName}`,
  });
  res.json({ success: true, data: { photoVersion: student.photoVersion } });
});

// DELETE /api/students/:id/photo
exports.deletePhoto = catchAsync(async (req, res) => {
  const student = await photoStudent(req.user, req.params.id, "+photo fullName gender");
  const old = student.photo?.key;
  student.photo = undefined;
  student.photoVersion = undefined;
  await student.save();
  if (old) await storage.remove(old).catch(() => null);
  res.json({ success: true, data: { photoVersion: null } });
});

// GET /api/students/:id/photo — الطاقم ضمن النطاق، وأولياء أمور طلاب نفس الحلقة
exports.getPhoto = catchAsync(async (req, res) => {
  const id = assertObjectId(req.params.id);
  let student;
  if (req.user.role === "parent") {
    const children = await Student.find({ parent: req.user._id, active: true }).select("halaqa").lean();
    const halaqas = children.map((child) => child.halaqa).filter(Boolean);
    student = await Student.findOne({ _id: id, $or: [{ parent: req.user._id }, { halaqa: { $in: halaqas }, active: true, gender: "male" }] }).select("+photo").lean();
  } else if (STAFF.includes(req.user.role)) {
    student = await Student.findOne({ ...(await studentQueryFor(req.user)), _id: id }).select("+photo").lean();
  }
  if (!student?.photo?.key || !storage.enabled() || !(await storage.exists(student.photo.key))) throw new AppError("لا توجد صورة", 404);
  res.set({
    "Content-Type": student.photo.mime,
    "Content-Length": String(student.photo.size),
    "Cache-Control": "private, max-age=86400",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  const stream = storage.openRead(student.photo.key);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
});

exports._internals = { parseIncident };
