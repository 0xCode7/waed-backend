const mongoose = require("mongoose");
const Student = require("../models/studentModel");
const User = require("../models/userModel");
const Halaqa = require("../models/halaqaModel");
const FollowUp = require("../models/studentFollowUpModel");
const Subscription = require("../models/subscriptionModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { generateTemporaryPassword, escapeRegex, convertDigits } = require("../utils/accounts");
const audit = require("../utils/audit");
const { notify } = require("../utils/notify");
const { parsePhone, assertObjectId } = require("../utils/validation");
const { computeStatus } = require("../utils/subscriptionStatus");
const { toParentFollowUp } = require("../utils/parentView");
const { scopedHalaqaIds } = require("../utils/scope");
const { enrolledStudentIds } = require("../utils/enrollment");
const { studentRecords, staffRecord } = require("./educationController");
const { buildMemorizationMap } = require("../utils/memorizationMap");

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
  if (user.role === "teacher" || user.role === "supervisor") {
    const ids = await scopedHalaqaIds(user);
    // + الطلاب الملتحقون بمجموعات برامج ضمن نطاقه
    return { $or: [{ halaqa: { $in: ids } }, { _id: { $in: await enrolledStudentIds(ids) } }] };
  }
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
  if (halaqa.program) throw new AppError("هذه مجموعة برنامج — يُلحق الطلاب بها من صفحة البرنامج", 400);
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

// GET /api/students?keyword=&active=&halaqa=<id>|none&teacher=&level=&page=&limit=&idsOnly=
// الإدارة: بحث بالاسم أو برقم هاتف ولي الأمر، تصفية، وتقسيم لصفحات عند إرسال page.
exports.getStudents = catchAsync(async (req, res) => {
  const filter = await studentQueryFor(req.user);
  const isAdmin = req.user.role === "admin";
  const keyword = typeof req.query.keyword === "string" ? req.query.keyword.trim() : "";
  if (keyword) {
    const byName = { fullName: { $regex: escapeRegex(keyword), $options: "i" } };
    const digits = convertDigits(keyword).replace(/\D/g, "");
    if (isAdmin && digits.length >= 4) {
      const parents = await User.find({ role: "parent", phone: { $regex: escapeRegex(digits) } }).select("_id").limit(200).lean();
      filter.$or = [byName, { parent: { $in: parents.map((item) => item._id) } }];
    } else {
      Object.assign(filter, byName);
    }
  }
  if (req.query.active === "true" || req.query.active === "false") filter.active = req.query.active === "true";
  if (typeof req.query.halaqa === "string" && req.query.halaqa && isAdmin) {
    filter.halaqa = req.query.halaqa === "none" ? null : assertObjectId(req.query.halaqa, "الحلقة غير صحيحة");
  }
  if (typeof req.query.teacher === "string" && req.query.teacher && isAdmin && !filter.halaqa) {
    const halaqas = await Halaqa.find({ teacher: assertObjectId(req.query.teacher, "المعلم غير صحيح") }).select("_id").lean();
    filter.halaqa = { $in: halaqas.map((item) => item._id) };
  }
  if (typeof req.query.level === "string" && req.query.level && isAdmin) {
    filter.level = req.query.level === "none" ? { $in: [null, ""] } : req.query.level;
  }
  // المعلم/المشرف: تصفية بحلقة من حلقاته فقط
  if (typeof req.query.halaqa === "string" && req.query.halaqa && isStaffEducator(req.user)) {
    const halaqaId = assertObjectId(req.query.halaqa, "الحلقة غير صحيحة");
    const ids = (await scopedHalaqaIds(req.user)).filter((id) => String(id) === halaqaId);
    filter.$or = [{ halaqa: { $in: ids } }, { _id: { $in: await enrolledStudentIds(ids) } }];
  }

  // "تحديد كل نتائج البحث" للعمليات الجماعية (حد أقصى 1000)
  if (isAdmin && req.query.idsOnly === "true") {
    const ids = await Student.find(filter).select("_id").sort("fullName").limit(1000).lean();
    return res.json({ success: true, results: ids.length, data: ids.map((item) => item._id) });
  }

  const paginated = isAdmin && req.query.page !== undefined;
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 25, 1), 100);
  const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
  let query = populateStudent(Student.find(filter), req.user).sort("fullName");
  if (paginated) query = query.skip((page - 1) * limit).limit(limit);
  const [students, total, levels] = await Promise.all([
    query,
    paginated ? Student.countDocuments(filter) : null,
    paginated ? Student.distinct("level", { level: { $nin: [null, ""] } }) : null,
  ]);

  let data = students.map((student) => student.toObject());
  if (isStaffEducator(req.user)) {
    const last = await lastFollowUps(students.map((item) => item._id));
    data = data.map((student) => ({ ...student, lastFollowUp: last.get(String(student._id)) || null }));
  }
  if (isAdmin) {
    const subscriptions = await Subscription.find({ student: { $in: students.map((item) => item._id) } });
    const statusByStudent = new Map(subscriptions.map((item) => [String(item.student), computeStatus(item)]));
    data = data.map((student) => ({ ...student, subscriptionStatus: statusByStudent.get(String(student._id)) || null }));
  }

  res.json({
    success: true,
    results: data.length,
    ...(paginated ? { total, page, pages: Math.ceil(total / limit), limit, levels: levels.sort() } : {}),
    data,
  });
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
  await audit.record(req.user, {
    action: "student.create",
    entity: { type: "student", id: student._id, label: student.fullName },
    summary: `إضافة الطالب ${student.fullName}${credentials ? " وإنشاء حساب ولي أمر جديد" : ""}`,
    meta: { halaqa: student.halaqa, parent: parent._id, parentCreated: Boolean(credentials) },
  });
  await notifyChildLinked(student, parent._id);
  res.status(201).json({
    success: true,
    data: await populateStudent(Student.findById(student._id)),
    parentCredentials: credentials,
  });
});

// إشعار ولي الأمر بربط ابن جديد بحسابه (تنبيه متعلق بالحساب)
const notifyChildLinked = (student, parentId) => notify([{
  user: parentId, type: "account", key: `child_linked:${student._id}:${parentId}`,
  title: `تم ربط ${student.fullName} بحسابك`,
  body: "يمكنك الآن متابعة حضوره وحفظه وواجباته من المنصة. إذا كان هذا غير صحيح، تواصل مع إدارة المركز.",
  link: `/dashboard/children/${student._id}`,
}]);

// أهم تغيير في التعديل يحدد نوع العملية في السجل
const STUDENT_AUDIT_FIELDS = ["fullName", "age", "gender", "halaqa", "parent", "active", "level", "memorizedJuz"];
function studentAction(changes) {
  const fields = changes.map((item) => item.field);
  if (fields.includes("parent")) return "student.parent_change";
  if (fields.includes("halaqa")) return "student.transfer";
  if (fields.includes("active")) return "student.status";
  return "student.update";
}

exports.updateStudent = catchAsync(async (req, res) => {
  const id = assertObjectId(req.params.id);
  const before = await Student.findById(id).lean();
  if (!before) throw new AppError("الطالب غير موجود", 404);
  const updates = pick(req.body, STUDENT_FIELDS);
  if (updates.halaqa) await ensureHalaqa(updates.halaqa);
  if (updates.halaqa === "") updates.halaqa = null;
  let parentCredentials = null;
  if (req.body.parent || req.body.parentPhone) {
    const resolved = await resolveParent(req.body);
    updates.parent = resolved.parent._id;
    parentCredentials = resolved.credentials;
  }
  const student = await populateStudent(Student.findByIdAndUpdate(id, updates, {
    returnDocument: "after",
    runValidators: true,
  }));
  if (!student) throw new AppError("الطالب غير موجود", 404);
  const changes = audit.diff(before, { ...before, ...updates }, STUDENT_AUDIT_FIELDS);
  if (changes.length) {
    await audit.record(req.user, {
      action: studentAction(changes),
      entity: { type: "student", id: student._id, label: student.fullName },
      summary: `تعديل بيانات الطالب ${student.fullName}`,
      changes,
      meta: parentCredentials ? { parentCreated: true } : undefined,
    });
    if (changes.some((item) => item.field === "parent")) await notifyChildLinked(student, updates.parent);
  }
  // لو اتعمل حساب ولي أمر جديد ترجع بيانات دخوله مرة واحدة (زي الإضافة)
  res.json({ success: true, data: student, parentCredentials });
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
// GET /api/students/:id/memorization-map — خريطة الحفظ (السور والأجزاء) من سجل الحفظ
// ولي الأمر: من الجلسات المكتملة بس (زي سجل المتابعة)
exports.getMemorizationMap = catchAsync(async (req, res) => {
  const student = await Student.findOne({ ...(await studentQueryFor(req.user)), _id: assertObjectId(req.params.id) }).select("fullName memorizedJuz").lean();
  if (!student) throw new AppError("الطالب غير موجود أو ليس لديك صلاحية", 404);
  const { items } = await studentRecords(student._id, { onlyCompleted: req.user.role === "parent", limit: 5000 });
  const map = buildMemorizationMap(items.map((item) => ({
    day: item.session?.day, memorization: item.memorization, review: item.review, farReview: item.farReview,
  })));
  res.json({ success: true, data: { student: { id: String(student._id), fullName: student.fullName, memorizedJuz: student.memorizedJuz || 0 }, ...map } });
});
exports._studentQueryFor = studentQueryFor;

// ====================== استيراد طلاب من ملف (Excel/CSV بيتقري في الواجهة) ======================
// POST /api/students/import { rows: [{ fullName, halaqa, gender, age, parentPhone, parentName }], preview }
// preview: true → نتيجة كل صف بدون أي تعديل. من غير preview → بيضيف الصفوف الجاهزة بس، وبيرجّع بيانات دخول أولياء الأمور الجداد.
// الاسم المكرر (مع طالب موجود أو صف تاني في نفس الملف) مايتضافش.
const IMPORT_MAX = 200;
const normName = (value) => convertDigits(String(value || ""))
  .replace(/[ً-ٟ]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/\s+/g, "").trim();
const GENDERS = { male: "male", ذكر: "male", ولد: "male", m: "male", female: "female", انثي: "female", أنثى: "female", انثى: "female", بنت: "female", f: "female" };
const genderOf = (value) => GENDERS[String(value || "").trim().toLowerCase()] || GENDERS[normName(value)] || null;

async function planImport(rows) {
  const [halaqas, existing] = await Promise.all([
    Halaqa.find({ program: null }).select("name active").lean(),
    Student.find({}).select("fullName").lean(),
  ]);
  const halaqaBy = new Map();
  halaqas.forEach((h) => { halaqaBy.set(String(h._id), h); halaqaBy.set(normName(h.name), h); halaqaBy.set(normName(h.name).replace(/^حلقه/, ""), h); });
  const taken = new Set(existing.map((s) => normName(s.fullName)));
  const phones = [];
  const plan = rows.map((raw, index) => {
    const errors = [];
    const fullName = String(raw?.fullName || "").replace(/\s+/g, " ").trim();
    if (fullName.split(" ").length < 2 || fullName.length > 100) errors.push("الاسم لازم يكون اسمين على الأقل");
    const halaqaKey = normName(raw?.halaqa).replace(/^حلقه/, "");
    const halaqa = raw?.halaqa ? (halaqaBy.get(String(raw.halaqa)) || halaqaBy.get(halaqaKey)) : null;
    if (raw?.halaqa && !halaqa) errors.push("الحلقة مش موجودة");
    if (halaqa && halaqa.active === false) errors.push("الحلقة موقوفة");
    const gender = genderOf(raw?.gender);
    if (!gender) errors.push("النوع لازم ذكر أو أنثى");
    // السن مطلوب في ملف الطالب
    let age = null;
    if (raw?.age !== undefined && raw?.age !== null && String(raw.age).trim() !== "") {
      age = Number(convertDigits(String(raw.age)));
      if (!Number.isInteger(age) || age < 3 || age > 30) errors.push("السن من 3 لـ 30");
    } else errors.push("السن ناقص");
    let phone = null;
    try { phone = parsePhone(convertDigits(String(raw?.parentPhone ?? "")), "رقم ولي الأمر غلط أو ناقص"); } catch (error) { errors.push(error.message); }
    if (phone) phones.push(phone);
    const key = normName(fullName);
    const duplicate = key && taken.has(key);
    if (key) taken.add(key);
    return { row: index + 1, fullName, halaqa: halaqa ? { _id: halaqa._id, name: halaqa.name } : null, gender, age, phone, parentName: String(raw?.parentName || "").trim(), errors, duplicate };
  });
  const users = await User.find({ phone: { $in: [...new Set(phones)] } }).select("phone role name").lean();
  const byPhone = new Map(users.map((u) => [u.phone, u]));
  const newParents = new Map();
  plan.forEach((item) => {
    if (!item.phone) return;
    const user = byPhone.get(item.phone);
    if (user && user.role !== "parent") item.errors.push("الرقم ده متسجل لحساب مش ولي أمر");
    else if (user) item.parent = "existing";
    else if (newParents.has(item.phone)) { item.parent = "new"; if (!item.parentName) item.parentName = newParents.get(item.phone); }
    else if (item.parentName.length < 3) item.errors.push("ولي الأمر جديد: اكتب اسمه");
    else { item.parent = "new"; newParents.set(item.phone, item.parentName); }
    item.parentLabel = user?.name || item.parentName;
  });
  plan.forEach((item) => { item.status = item.errors.length ? "error" : item.duplicate ? "duplicate" : "ready"; });
  return plan;
}

const importView = (item) => ({
  row: item.row, fullName: item.fullName, halaqa: item.halaqa?.name || null, gender: item.gender, age: item.age,
  parent: item.parent || null, parentName: item.parentLabel || null, status: item.status, errors: item.errors,
});

exports.importStudents = catchAsync(async (req, res) => {
  const rows = req.body?.rows;
  if (!Array.isArray(rows) || !rows.length) throw new AppError("مفيش صفوف في الملف", 400);
  if (rows.length > IMPORT_MAX) throw new AppError(`أقصى عدد في المرة ${IMPORT_MAX} طالب`, 400);
  const plan = await planImport(rows);
  const summary = (list) => ({ total: list.length, ready: list.filter((i) => i.status === "ready").length, errors: list.filter((i) => i.status === "error").length, duplicates: list.filter((i) => i.status === "duplicate").length });
  if (req.body.preview !== false) return res.json({ success: true, preview: true, summary: summary(plan), data: plan.map(importView) });

  const credentials = [];
  for (const item of plan.filter((i) => i.status === "ready")) {
    try {
      const student = new Student({ fullName: item.fullName, gender: item.gender, age: item.age, halaqa: item.halaqa?._id || null, parent: new mongoose.Types.ObjectId() });
      await student.validate();
      const { parent, credentials: created } = await resolveParent({ parentPhone: item.phone, parentName: item.parentName });
      if (created) credentials.push(created);
      student.parent = parent._id;
      await student.save();
      await notifyChildLinked(student, parent._id);
      item.status = "created";
    } catch (error) {
      item.status = "error";
      item.errors.push(error.message || "تعذر الإضافة");
    }
  }
  const created = plan.filter((i) => i.status === "created").length;
  await audit.record(req.user, {
    action: "student.import",
    entity: { type: "students", label: `${created} طالب` },
    summary: `استيراد ${created} طالب من ملف${credentials.length ? ` وإنشاء ${credentials.length} حساب ولي أمر` : ""}`,
    meta: { rows: rows.length, created, parentsCreated: credentials.length },
  });
  res.status(201).json({ success: true, summary: { ...summary(plan), created }, data: plan.map(importView), parentCredentials: credentials });
});
exports._importInternals = { planImport, genderOf, normName };
