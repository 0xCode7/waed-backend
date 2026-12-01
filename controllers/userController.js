const User = require("../models/userModel");
const Halaqa = require("../models/halaqaModel");
const Student = require("../models/studentModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const {
  normalizePhone,
  generateTemporaryPassword,
  escapeRegex,
  publicUser,
} = require("../utils/accounts");

const ROLES = ["admin", "teacher", "parent", "student"];

// الحلقات وعدد الطلاب لكل معلم
const teacherStats = async (teacherIds) => {
  const halaqas = await Halaqa.find({ teacher: { $in: teacherIds } }).select("name teacher active");
  const counts = await Student.aggregate([
    { $match: { halaqa: { $in: halaqas.map((item) => item._id) }, active: true } },
    { $group: { _id: "$halaqa", count: { $sum: 1 } } },
  ]);
  const countMap = new Map(counts.map((item) => [String(item._id), item.count]));
  return (teacherId) => {
    const own = halaqas.filter((item) => String(item.teacher) === String(teacherId));
    return {
      halaqas: own.map((item) => ({ _id: item._id, name: item.name, active: item.active })),
      studentsCount: own.reduce((sum, item) => sum + (countMap.get(String(item._id)) || 0), 0),
    };
  };
};

// GET /api/users?role=teacher&keyword=&active=true|false
exports.getAllUsers = catchAsync(async (req, res) => {
  const filter = {};
  if (ROLES.includes(req.query.role)) filter.role = req.query.role;
  if (req.query.active === "true" || req.query.active === "false") filter.active = req.query.active === "true";
  if (req.query.keyword) {
    const pattern = { $regex: escapeRegex(req.query.keyword.trim()), $options: "i" };
    filter.$or = [{ name: pattern }, { phone: pattern }];
  }

  const users = await User.find(filter).sort(filter.role ? "name" : "-createdAt");
  let data = users.map(publicUser);
  if (filter.role === "teacher") {
    const statsFor = await teacherStats(users.map((item) => item._id));
    data = data.map((user) => ({ ...user, ...statsFor(user._id) }));
  }
  res.json({ success: true, results: data.length, data });
});

exports.getUser = catchAsync(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) throw new AppError("المستخدم غير موجود", 404);
  let data = publicUser(user);
  if (user.role === "teacher") data = { ...data, ...(await teacherStats([user._id]))(user._id) };
  if (user.role === "parent") {
    data.children = await Student.find({ parent: user._id }).select("fullName age active halaqa").populate("halaqa", "name");
  }
  res.json({ success: true, data });
});

// لو مفيش كلمة سر بيتعمل كلمة سر مؤقتة وترجع مرة واحدة في الرد
exports.createUser = catchAsync(async (req, res) => {
  const { name, gender, role } = req.body;
  if (!ROLES.includes(role)) throw new AppError("نوع الحساب غير صحيح", 400);
  const temporaryPassword = req.body.password ? null : generateTemporaryPassword();

  const user = await User.create({
    name,
    gender,
    role,
    phone: normalizePhone(req.body.phone),
    password: req.body.password || temporaryPassword,
    mustChangePassword: true,
  });

  res.status(201).json({
    success: true,
    data: publicUser(user),
    credentials: temporaryPassword ? { name: user.name, phone: user.phone, temporaryPassword } : null,
  });
});

exports.updateUser = catchAsync(async (req, res) => {
  const allowed = ["name", "phone", "gender", "role", "active"];
  const updates = {};
  allowed.forEach((field) => {
    if (req.body[field] !== undefined) updates[field] = req.body[field];
  });
  if (updates.phone) updates.phone = normalizePhone(updates.phone);
  if (req.user._id.equals(req.params.id) && (updates.active === false || (updates.role && updates.role !== "admin"))) {
    throw new AppError("لا يمكنك إيقاف حسابك أو تغيير صلاحيته", 400);
  }
  const user = await User.findByIdAndUpdate(req.params.id, updates, {
    returnDocument: "after",
    runValidators: true,
  });
  if (!user) throw new AppError("المستخدم غير موجود", 404);
  res.json({ success: true, data: publicUser(user) });
});

// PATCH /api/users/:id/reset-password  (إدارة) — كلمة سر مؤقتة جديدة
exports.resetPassword = catchAsync(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) throw new AppError("المستخدم غير موجود", 404);
  const temporaryPassword = generateTemporaryPassword();
  user.password = temporaryPassword;
  user.mustChangePassword = true;
  user.refreshToken = undefined;
  await user.save();
  res.json({ success: true, data: { name: user.name, phone: user.phone, temporaryPassword } });
});
