const User = require("../models/userModel");
const Halaqa = require("../models/halaqaModel");
const Student = require("../models/studentModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const {
  generateTemporaryPassword,
  escapeRegex,
  publicUser,
  convertDigits,
} = require("../utils/accounts");
const HalaqaReport = require("../models/halaqaReportModel");
const audit = require("../utils/audit");
const chatEvents = require("../utils/chatEvents");
const { today, addDays } = require("../utils/dates");
const { parsePhone, assertPassword, assertObjectId } = require("../utils/validation");

const ROLES = ["admin", "supervisor", "teacher", "parent", "student"];

// الحلقات وعدد الطلاب لكل معلم (أو لكل مشرف: field = "supervisor")
const teacherStats = async (teacherIds, field = "teacher") => {
  const halaqas = await Halaqa.find({ [field]: { $in: teacherIds } }).select(`name active ${field}`);
  const counts = await Student.aggregate([
    { $match: { halaqa: { $in: halaqas.map((item) => item._id) }, active: true } },
    { $group: { _id: "$halaqa", count: { $sum: 1 } } },
  ]);
  const countMap = new Map(counts.map((item) => [String(item._id), item.count]));
  return (teacherId) => {
    const own = halaqas.filter((item) => String(item[field]) === String(teacherId));
    return {
      halaqas: own.map((item) => ({ _id: item._id, name: item.name, active: item.active })),
      studentsCount: own.reduce((sum, item) => sum + (countMap.get(String(item._id)) || 0), 0),
    };
  };
};

// نشاط المعلم: الجلسات التي سجّلها آخر 30 يومًا وآخر جلسة (من الجلسات الفعلية)
const teacherActivity = async (teacherIds) => {
  const since = addDays(today(), -29);
  const rows = await HalaqaReport.aggregate([
    { $match: { teacher: { $in: teacherIds } } },
    {
      $group: {
        _id: "$teacher",
        lastDate: { $max: "$date" },
        recent: { $sum: { $cond: [{ $gte: ["$day", since] }, 1, 0] } },
      },
    },
  ]);
  const map = new Map(rows.map((row) => [String(row._id), row]));
  return (id) => {
    const row = map.get(String(id));
    return { sessionsLast30: row?.recent ?? 0, lastSessionDate: row?.lastDate ?? null };
  };
};

// GET /api/users?role=&keyword=&active=&page=&limit=&withoutHalaqas=true&passwordPending=true
exports.getAllUsers = catchAsync(async (req, res) => {
  const filter = {};
  if (ROLES.includes(req.query.role)) filter.role = req.query.role;
  if (req.query.active === "true" || req.query.active === "false") filter.active = req.query.active === "true";
  if (typeof req.query.keyword === "string" && req.query.keyword.trim()) {
    const keyword = req.query.keyword.trim();
    const pattern = { $regex: escapeRegex(keyword), $options: "i" };
    const digits = convertDigits(keyword).replace(/\D/g, "");
    filter.$or = [{ name: pattern }, { phone: digits.length >= 3 ? { $regex: escapeRegex(digits) } : pattern }];
  }
  // معلمون بدون حلقات نشطة
  if (req.query.withoutHalaqas === "true" && filter.role === "teacher") {
    filter._id = { $nin: await Halaqa.distinct("teacher", { active: true }) };
  }
  // أولياء أمور لم يغيّروا كلمة المرور المؤقتة بعد
  if (req.query.passwordPending === "true") filter.mustChangePassword = true;

  const paginated = req.query.page !== undefined;
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 25, 1), 100);
  const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
  let query = User.find(filter).sort(filter.role ? "name" : "-createdAt");
  if (paginated) query = query.skip((page - 1) * limit).limit(limit);
  const [users, total] = await Promise.all([query, paginated ? User.countDocuments(filter) : null]);

  let data = users.map(publicUser);
  const ids = users.map((item) => item._id);
  if (filter.role === "teacher" || filter.role === "supervisor") {
    const [statsFor, activityFor] = await Promise.all([
      teacherStats(ids, filter.role),
      filter.role === "teacher" ? teacherActivity(ids) : null,
    ]);
    data = data.map((user) => ({ ...user, ...statsFor(user._id), ...(activityFor ? activityFor(user._id) : {}) }));
  }
  if (filter.role === "parent") {
    const counts = await Student.aggregate([
      { $match: { parent: { $in: ids } } },
      { $group: { _id: "$parent", total: { $sum: 1 }, active: { $sum: { $cond: ["$active", 1, 0] } }, names: { $push: "$fullName" } } },
    ]);
    const map = new Map(counts.map((row) => [String(row._id), row]));
    data = data.map((user) => {
      const row = map.get(String(user._id));
      return { ...user, childrenCount: row?.total ?? 0, activeChildren: row?.active ?? 0, childrenNames: (row?.names ?? []).slice(0, 5) };
    });
  }
  res.json({
    success: true,
    results: data.length,
    ...(paginated ? { total, page, pages: Math.ceil(total / limit), limit } : {}),
    data,
  });
});

exports.getUser = catchAsync(async (req, res) => {
  const user = await User.findById(assertObjectId(req.params.id));
  if (!user) throw new AppError("المستخدم غير موجود", 404);
  let data = publicUser(user);
  if (user.role === "teacher" || user.role === "supervisor") data = { ...data, ...(await teacherStats([user._id], user.role))(user._id) };
  if (user.role === "teacher") data = { ...data, ...(await teacherActivity([user._id]))(user._id) };
  if (user.role === "parent") {
    data.children = await Student.find({ parent: user._id }).select("fullName age active halaqa").populate("halaqa", "name");
  }
  res.json({ success: true, data });
});

// لو مفيش كلمة سر بيتعمل كلمة سر مؤقتة وترجع مرة واحدة في الرد.
// في الحالتين كلمة المرور مؤقتة ويجب تغييرها عند أول دخول.
exports.createUser = catchAsync(async (req, res) => {
  const { name, gender, role } = req.body;
  if (!ROLES.includes(role)) throw new AppError("نوع الحساب غير صحيح", 400);
  const phone = parsePhone(req.body.phone);
  if (req.body.password) assertPassword(req.body.password);
  const temporaryPassword = req.body.password ? null : generateTemporaryPassword();

  const user = new User({ name, gender, role, phone });
  user.issueTemporaryPassword(req.body.password || temporaryPassword);
  await user.save();
  await audit.record(req.user, {
    action: "user.create",
    entity: { type: role, id: user._id, label: user.name },
    summary: `إنشاء حساب ${user.name}`,
    meta: { role },
  });

  res.status(201).json({
    success: true,
    data: publicUser(user),
    credentials: temporaryPassword ? { name: user.name, phone: user.phone, temporaryPassword } : null,
  });
});

exports.updateUser = catchAsync(async (req, res) => {
  const allowed = ["name", "phone", "gender", "role", "active", "permissions"];
  const updates = {};
  allowed.forEach((field) => {
    if (req.body[field] !== undefined) updates[field] = req.body[field];
  });
  assertObjectId(req.params.id);
  if (updates.phone !== undefined) updates.phone = parsePhone(updates.phone);
  if (updates.role !== undefined && !ROLES.includes(updates.role)) throw new AppError("نوع الحساب غير صحيح", 400);
  if (updates.active !== undefined && typeof updates.active !== "boolean") throw new AppError("قيمة الحالة غير صحيحة", 400);
  if (updates.permissions !== undefined) {
    if (!Array.isArray(updates.permissions) || updates.permissions.some((item) => !User.PERMISSIONS.includes(item))) {
      throw new AppError("الصلاحيات غير صحيحة", 400);
    }
    updates.permissions = [...new Set(updates.permissions)];
  }
  if (req.user._id.equals(req.params.id) && (updates.active === false || (updates.role && updates.role !== "admin"))) {
    throw new AppError("لا يمكنك إيقاف حسابك أو تغيير صلاحيته", 400);
  }
  const before = await User.findById(req.params.id).lean();
  if (!before) throw new AppError("المستخدم غير موجود", 404);
  // الصلاحيات المحددة للمعلم والمشرف فقط؛ تُزال عند تغيير الدور لغيرهما
  if (!["teacher", "supervisor"].includes(updates.role || before.role) && (updates.permissions?.length || before.permissions?.length)) {
    updates.permissions = [];
  }
  const user = await User.findByIdAndUpdate(req.params.id, updates, {
    returnDocument: "after",
    runValidators: true,
  });
  if (!user) throw new AppError("المستخدم غير موجود", 404);
  // الحساب الموقوف يُقطع اتصاله الفوري بالمحادثات فورًا
  if (updates.active === false || (updates.role && updates.role !== before.role)) chatEvents.disconnect(user._id);
  const changes = audit.diff(before, { ...before, ...updates }, ["name", "phone", "gender", "role", "active", "permissions"]);
  if (changes.length) {
    const fields = changes.map((item) => item.field);
    await audit.record(req.user, {
      action: fields.includes("role") ? "user.role_change" : fields.includes("permissions") ? "user.permissions" : fields.includes("active") ? "user.status" : "user.update",
      entity: { type: user.role, id: user._id, label: user.name },
      summary: fields.includes("active") ? `${user.active ? "تفعيل" : "إيقاف"} حساب ${user.name}` : `تعديل حساب ${user.name}`,
      changes,
    });
  }
  res.json({ success: true, data: publicUser(user) });
});

// PATCH /api/users/:id/reset-password  (إدارة) — كلمة سر مؤقتة جديدة
// تُعرض مرة واحدة، لا تُخزن إلا كـhash، ويجب تغييرها عند الدخول، وكل الجلسات السابقة تبطل.
exports.resetPassword = catchAsync(async (req, res) => {
  const user = await User.findById(assertObjectId(req.params.id));
  if (!user) throw new AppError("المستخدم غير موجود", 404);
  if (req.user._id.equals(user._id)) {
    throw new AppError("لتغيير كلمة مرورك استخدم صفحة تغيير كلمة المرور", 400);
  }
  const temporaryPassword = generateTemporaryPassword();
  user.issueTemporaryPassword(temporaryPassword);
  await user.save();
  // لا تُسجل كلمة المرور نفسها
  await audit.record(req.user, {
    action: "user.password_reset",
    entity: { type: user.role, id: user._id, label: user.name },
    summary: `إصدار كلمة مرور مؤقتة لـ ${user.name}`,
  });
  res.json({ success: true, data: { name: user.name, phone: user.phone, temporaryPassword } });
});

// POST /api/users/:id/transfer-halaqas { toTeacher, halaqas?: [] } — نقل مسؤولية حلقات معلم لمعلم آخر
// السجلات التاريخية تبقى منسوبة لمن سجّلها؛ الصلاحية تنتقل فورًا للمعلم الجديد (نطاق الحلقة الحالي).
exports.transferHalaqas = catchAsync(async (req, res) => {
  const from = await User.findOne({ _id: assertObjectId(req.params.id), role: "teacher" });
  if (!from) throw new AppError("المعلم غير موجود", 404);
  const to = await User.findOne({ _id: assertObjectId(req.body.toTeacher, "اختر المعلم الجديد"), role: "teacher" });
  if (!to) throw new AppError("المعلم الجديد غير صحيح", 400);
  if (String(to._id) === String(from._id)) throw new AppError("اختر معلمًا آخر", 400);
  if (!to.active) throw new AppError("حساب المعلم الجديد متوقف", 400);
  const filter = { teacher: from._id };
  if (req.body.halaqas !== undefined) {
    if (!Array.isArray(req.body.halaqas) || !req.body.halaqas.length) throw new AppError("اختر الحلقات", 400);
    filter._id = { $in: req.body.halaqas.map((id) => assertObjectId(id, "حلقة غير صحيحة")) };
  }
  const halaqas = await Halaqa.find(filter).select("name").lean();
  if (!halaqas.length) throw new AppError("لا توجد حلقات لنقلها", 400);
  const result = await Halaqa.updateMany({ _id: { $in: halaqas.map((h) => h._id) }, teacher: from._id }, { $set: { teacher: to._id } });
  await audit.record(req.user, {
    action: "teacher.transfer_halaqas",
    entity: { type: "teacher", id: from._id, label: from.name },
    summary: `نقل ${result.modifiedCount} حلقة من ${from.name} إلى ${to.name}`,
    changes: [{ field: "teacher", from: String(from._id), to: String(to._id) }],
    meta: { halaqas: halaqas.map((h) => ({ id: h._id, name: h.name })), toTeacher: { id: to._id, name: to.name } },
  });
  res.json({ success: true, message: `تم نقل ${result.modifiedCount} حلقة إلى ${to.name}`, data: { moved: result.modifiedCount } });
});

// PUT /api/users/:id/halaqas { add?: [], remove?: [] } — حلقات المشرف
// الإزالة تلغي الوصول فورًا لأن نطاق المشرف يُحسب من Halaqa.supervisor في كل طلب.
exports.setSupervisedHalaqas = catchAsync(async (req, res) => {
  const supervisor = await User.findOne({ _id: assertObjectId(req.params.id), role: "supervisor" });
  if (!supervisor) throw new AppError("المشرف غير موجود", 404);
  const toIds = (list, label) => (list === undefined ? [] : (Array.isArray(list) ? list : [null]).map((id) => assertObjectId(id, label)));
  const add = toIds(req.body.add, "حلقة غير صحيحة");
  const remove = toIds(req.body.remove, "حلقة غير صحيحة");
  if (!add.length && !remove.length) throw new AppError("اختر الحلقات", 400);
  const [added, removed] = await Promise.all([
    add.length ? Halaqa.updateMany({ _id: { $in: add } }, { $set: { supervisor: supervisor._id } }) : { modifiedCount: 0 },
    remove.length ? Halaqa.updateMany({ _id: { $in: remove }, supervisor: supervisor._id }, { $set: { supervisor: null } }) : { modifiedCount: 0 },
  ]);
  await audit.record(req.user, {
    action: "supervisor.assign",
    entity: { type: "supervisor", id: supervisor._id, label: supervisor.name },
    summary: `حلقات المشرف ${supervisor.name}: إضافة ${added.modifiedCount}، إزالة ${removed.modifiedCount}`,
    meta: { add, remove },
  });
  res.json({ success: true, message: "تم تحديث حلقات المشرف", data: { added: added.modifiedCount, removed: removed.modifiedCount } });
});
