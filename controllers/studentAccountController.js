// حساب دخول الطالب — تنشئه الإدارة فقط (لا تسجيل ذاتي للأطفال).
// الدخول بـ "كود طالب" من 8 أرقام يبدأ بـ 9 (لا يتعارض مع أرقام الهواتف المصرية) + كلمة مرور مؤقتة
// يجب تغييرها عند أول دخول (نفس آلية Phase 00). الحساب يرى ملفه التعليمي فقط.
const crypto = require("crypto");
const Student = require("../models/studentModel");
const User = require("../models/userModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const audit = require("../utils/audit");
const { assertObjectId } = require("../utils/validation");
const { generateTemporaryPassword } = require("../utils/accounts");

const newLoginCode = () => `9${String(crypto.randomInt(0, 10_000_000)).padStart(7, "0")}`;

async function loadStudent(id) {
  const student = await Student.findById(assertObjectId(id, "الطالب غير موجود")).select("fullName userAccount active gender");
  if (!student) throw new AppError("الطالب غير موجود", 404);
  return student;
}

const accountView = (user) => (user ? {
  exists: true,
  login: user.phone,
  active: user.active,
  passwordChangeRequired: Boolean(user.mustChangePassword && user.tempPasswordIssuedAt),
  createdAt: user.createdAt,
} : { exists: false });

// GET /api/students/:id/account
exports.getAccount = catchAsync(async (req, res) => {
  const student = await loadStudent(req.params.id);
  const user = student.userAccount ? await User.findOne({ _id: student.userAccount, role: "student" }) : null;
  res.json({ success: true, data: accountView(user) });
});

// POST /api/students/:id/account — إنشاء الحساب، أو إصدار كلمة مرور مؤقتة جديدة لو موجود
exports.issueAccount = catchAsync(async (req, res) => {
  const student = await loadStudent(req.params.id);
  if (!student.active) throw new AppError("لا يمكن إنشاء حساب لطالب متوقف", 400);
  const password = generateTemporaryPassword();
  let user = student.userAccount ? await User.findOne({ _id: student.userAccount, role: "student" }).select("+refreshToken") : null;
  let created = false;
  if (user) {
    user.issueTemporaryPassword(password);
    await user.save();
  } else {
    for (let attempt = 0; attempt < 5 && !user; attempt += 1) {
      const login = newLoginCode();
      if (await User.exists({ phone: login })) continue;
      user = new User({ name: student.fullName, role: "student", phone: login, gender: student.gender });
      user.issueTemporaryPassword(password);
      await user.save();
    }
    if (!user) throw new AppError("تعذر إنشاء كود دخول، حاول مرة أخرى", 500);
    // ربط ذري: لو أُنشئ حساب آخر في نفس اللحظة نلغي هذا
    const linked = await Student.findOneAndUpdate({ _id: student._id, userAccount: null }, { $set: { userAccount: user._id } });
    if (!linked) {
      await User.updateOne({ _id: user._id }, { $set: { active: false } });
      throw new AppError("تم إنشاء حساب لهذا الطالب للتو. حدّث الصفحة.", 409);
    }
    created = true;
  }
  await audit.record(req.user, {
    action: created ? "student.account_create" : "student.account_reset",
    entity: { type: "student", id: student._id, label: student.fullName },
    summary: created ? "إنشاء حساب دخول للطالب" : "إعادة تعيين كلمة مرور حساب الطالب",
  });
  res.status(created ? 201 : 200).json({
    success: true,
    message: created ? "تم إنشاء حساب الطالب" : "تم إصدار كلمة مرور مؤقتة جديدة",
    data: { account: accountView(user), credentials: { login: user.phone, password } },
  });
});

// PATCH /api/students/:id/account { active }
exports.setAccountStatus = catchAsync(async (req, res) => {
  const student = await loadStudent(req.params.id);
  if (typeof req.body?.active !== "boolean") throw new AppError("حدد حالة الحساب", 400);
  const user = student.userAccount ? await User.findOne({ _id: student.userAccount, role: "student" }) : null;
  if (!user) throw new AppError("لا يوجد حساب لهذا الطالب", 404);
  if (user.active !== req.body.active) {
    user.active = req.body.active;
    // الإيقاف يُنهي كل الجلسات المفتوحة فورًا
    if (!user.active) {
      user.tokenVersion = (user.tokenVersion || 0) + 1;
      user.refreshToken = undefined;
    }
    await user.save({ validateBeforeSave: false });
    await audit.record(req.user, {
      action: "student.account_status",
      entity: { type: "student", id: student._id, label: student.fullName },
      summary: user.active ? "تفعيل حساب الطالب" : "إيقاف حساب الطالب",
      changes: [{ field: "accountActive", from: !user.active, to: user.active }],
    });
  }
  res.json({ success: true, message: user.active ? "تم تفعيل الحساب" : "تم إيقاف الحساب", data: accountView(user) });
});
