const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const User = require("../models/userModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { generateToken, generateRefreshToken } = require("../utils/generateToken");
const { publicUser, normalizePhone } = require("../utils/accounts");
const { LIMITS, isString, assertPassword } = require("../utils/validation");
const limiter = require("../utils/rateLimiter");
const { notify } = require("../utils/notify");
const audit = require("../utils/audit");
const resetCode = require("../utils/resetCode");

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

// مقارنة وهمية لما الرقم مش موجود علشان زمن الرد ما يكشفش وجود الحساب
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 12);

const LOGIN_FAILED = "رقم الهاتف أو كلمة المرور غير صحيحة";
const SESSION_EXPIRED = "انتهت الجلسة، سجّل الدخول مرة أخرى";

const issueTokens = async (user) => {
  const version = user.tokenVersion || 0;
  const token = generateToken(user._id, version);
  const refreshToken = generateRefreshToken(user._id, version);
  user.refreshToken = hashToken(refreshToken);
  await user.save({ validateBeforeSave: false });
  return { token, refreshToken };
};

// البحث بالرقم بعد توحيده، ثم بالصيغة المدخلة كما هي (لحسابات قديمة اتسجلت بصيغة مختلفة).
// المدخل هنا نص مؤكد، وsanitizeFilter طبقة حماية إضافية.
async function findByPhone(rawPhone) {
  const candidates = [...new Set([normalizePhone(rawPhone), rawPhone.trim()].filter(Boolean))];
  for (const phone of candidates) {
    const user = await User.findOne({ phone })
      .setOptions({ sanitizeFilter: true })
      .select("+password +refreshToken");
    if (user) return user;
  }
  return null;
}

exports.login = catchAsync(async (req, res) => {
  const body = req.body || {};
  const rawPhone = body.phone ?? body.username;
  const { password } = body;

  if (!isString(rawPhone, LIMITS.phone) || !isString(password, LIMITS.password)) {
    throw new AppError("أدخل رقم الهاتف وكلمة المرور", 400);
  }

  const account = normalizePhone(rawPhone) || rawPhone.trim();
  if (limiter.checkLogin(req, res, account)) return;

  const user = await findByPhone(rawPhone);
  const valid = user
    ? await user.comparePassword(password)
    : (await bcrypt.compare(password, DUMMY_HASH), false);

  if (!valid) {
    limiter.recordLoginFailure(req, account);
    throw new AppError(LOGIN_FAILED, 401);
  }
  limiter.recordLoginSuccess(req, account);
  if (!user.active) throw new AppError("هذا الحساب غير مفعل. تواصل مع إدارة المركز.", 403);

  res.status(200).json({
    success: true,
    data: { user: publicUser(user), ...(await issueTokens(user)) },
  });
});

// allowPasswordChange: المسارات المسموحة قبل تغيير كلمة المرور المؤقتة (me / change-password / logout)
const authenticate = ({ allowPasswordChange = false } = {}) => catchAsync(async (req, res, next) => {
  const header = req.headers.authorization;
  const token = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token || token.length > LIMITS.token) throw new AppError("سجل الدخول أولاً", 401);

  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  const user = await User.findById(decoded.id);
  if (!user || !user.active) throw new AppError("الحساب غير موجود أو غير مفعل", 401);
  if ((decoded.v || 0) !== (user.tokenVersion || 0)) throw new AppError(SESSION_EXPIRED, 401);

  if (user.passwordChangeRequired && !allowPasswordChange) {
    throw new AppError("يجب تغيير كلمة المرور المؤقتة أولاً", 403, "PASSWORD_CHANGE_REQUIRED");
  }

  req.user = user;
  next();
});

exports.protect = authenticate();
exports.protectAllowingPasswordChange = authenticate({ allowPasswordChange: true });

exports.allowTo = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) return next(new AppError("ليس لديك صلاحية", 403));
  next();
};

// الإدارة، أو مستخدم من الأدوار المحددة يملك الصلاحية المحددة (مثل finance / student_affairs)
const hasPermission = (user, permission) => user.role === "admin"
  || (["teacher", "supervisor"].includes(user.role) && (user.permissions || []).includes(permission));
exports.hasPermission = hasPermission;
exports.allowPermission = (permission) => (req, res, next) => {
  if (!hasPermission(req.user, permission)) return next(new AppError("ليس لديك صلاحية", 403));
  next();
};

exports.me = (req, res) => res.json({ success: true, data: publicUser(req.user) });

// PATCH /api/auth/me { name } — تعديل الاسم فقط. رقم الهاتف (وسيلة الدخول) والدور والعلاقات الأسرية
// تُعدل من الإدارة فقط. حساب الطالب لا يعدّل اسمه (تديره الإدارة).
exports.updateMe = catchAsync(async (req, res) => {
  if (req.user.role === "student") throw new AppError("بيانات حساب الطالب تعدلها إدارة المركز", 403);
  const name = typeof req.body?.name === "string" ? req.body.name.trim().replace(/\s+/g, " ") : "";
  if (name.length < 3 || name.length > 60) throw new AppError("الاسم يجب أن يكون بين 3 و60 حرفًا", 400);
  if (name !== req.user.name) {
    const before = req.user.name;
    req.user.name = name;
    await req.user.save({ validateBeforeSave: false });
    await audit.record(req.user, {
      action: "user.self_update", entity: { type: "user", id: req.user._id, label: name },
      summary: "تعديل الاسم من صفحة الحساب", changes: [{ field: "name", from: before, to: name }],
    });
  }
  res.json({ success: true, message: "تم حفظ البيانات", data: publicUser(req.user) });
});

// PUT /api/auth/me/nav-order { order: [key] } — تفضيل عرض للحساب نفسه فقط، لا يمنح أي صلاحية.
// أسماء العناصر تعرفها الواجهة؛ هنا نتحقق من الشكل والحجم فقط.
exports.updateNavOrder = catchAsync(async (req, res) => {
  const order = req.body?.order;
  const valid = Array.isArray(order) && order.length <= 60 && new Set(order).size === order.length
    && order.every((key) => typeof key === "string" && /^[a-z0-9-]{1,40}$/.test(key));
  if (!valid) throw new AppError("ترتيب القائمة غير صحيح", 400);
  const user = await User.findByIdAndUpdate(req.user._id, order.length ? { $set: { navOrder: order } } : { $unset: { navOrder: 1 } }, { returnDocument: "after" });
  res.json({ success: true, message: "تم حفظ ترتيب القائمة", data: publicUser(user) });
});

exports.refreshToken = catchAsync(async (req, res) => {
  const { refreshToken } = req.body || {};
  if (!isString(refreshToken, LIMITS.token)) throw new AppError(SESSION_EXPIRED, 401);

  let decoded;
  try {
    decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
  } catch {
    throw new AppError(SESSION_EXPIRED, 401);
  }
  const user = await User.findById(decoded.id).select("+refreshToken");
  if (
    !user
    || !user.active
    || !user.refreshToken
    || user.refreshToken !== hashToken(refreshToken)
    || (decoded.v || 0) !== (user.tokenVersion || 0)
  ) {
    throw new AppError(SESSION_EXPIRED, 401);
  }

  // Rotation: التوكن القديم يبطل تلقائيًا لأن الـhash المخزن اتغير
  res.json({ success: true, data: { user: publicUser(user), ...(await issueTokens(user)) } });
});

exports.logout = catchAsync(async (req, res) => {
  await User.findByIdAndUpdate(req.user._id, { $unset: { refreshToken: 1 } });
  res.json({ success: true, message: "تم تسجيل الخروج" });
});

exports.changePassword = catchAsync(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!isString(currentPassword, LIMITS.password) || typeof newPassword !== "string" || !newPassword) {
    throw new AppError("أدخل كلمة المرور الحالية والجديدة", 400);
  }
  assertPassword(newPassword, "كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف");
  if (limiter.checkPasswordChange(req, res)) return;

  const user = await User.findById(req.user._id).select("+password");
  if (!(await user.comparePassword(currentPassword))) {
    limiter.recordPasswordChangeFailure(req);
    throw new AppError("كلمة المرور الحالية غير صحيحة", 400);
  }
  if (currentPassword === newPassword) {
    throw new AppError("اختر كلمة مرور جديدة مختلفة عن الحالية", 400);
  }
  limiter.resetPasswordChangeFailures(req);

  user.password = newPassword;
  user.mustChangePassword = false;
  user.tempPasswordIssuedAt = null;
  // إبطال أي جلسة أخرى مفتوحة بكلمة المرور القديمة؛ الجهاز الحالي ياخد توكنات جديدة
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  user.refreshToken = undefined;
  await user.save();
  await notify([{
    user: user._id, type: "account", key: `account_password:${user._id}:${user.tokenVersion}`,
    title: "تم تغيير كلمة المرور",
    body: "تم تغيير كلمة مرور حسابك. إذا لم تكن أنت من قام بذلك، تواصل مع إدارة المركز فورًا.",
    link: "/dashboard/account",
  }]);

  res.json({
    success: true,
    message: "تم تغيير كلمة المرور بنجاح",
    data: { user: publicUser(user), ...(await issueTokens(user)) },
  });
});

// الكود ثم الحساب، لخطوتي الاستعادة. يرجع null لو رُدّ على الطلب بحد المحاولات.
// حسابات الإدارة مستثناة: كود واحد لكل الحسابات لا يفتح لوحة الإدارة نفسها.
async function accountForReset(req, res) {
  const { phone, code } = req.body || {};
  if (!isString(phone, LIMITS.phone)) throw new AppError("أدخل رقم الهاتف أو كود الطالب", 400);
  if (!isString(code, 64)) throw new AppError("أدخل كود الاستعادة", 400);
  if (limiter.checkReset(req, res)) return null;
  // الكود أولًا: من لا يملكه لا يعرف هل الرقم مسجل أم لا
  if (!resetCode.matches(code)) {
    if (limiter.recordResetFailure(req)) {
      const admins = await User.find({ role: "admin", active: true }).select("_id").lean();
      await notify(admins.map((admin) => ({ user: admin._id, type: "account", key: `reset_locked:${Date.now()}`, title: "محاولات كثيرة لتخمين كود الاستعادة", body: "أُقفلت استعادة كلمة المرور ٢٤ ساعة. إن لم تكن المحاولات منكم، غيّروا الأكواد.", link: "/dashboard/audit" })));
    }
    throw new AppError("كود الاستعادة غير صحيح", 400, "RESET_CODE_INVALID");
  }
  const user = await findByPhone(phone);
  if (!user) throw new AppError("لا يوجد حساب بهذا الرقم", 404, "RESET_ACCOUNT");
  if (user.role === "admin") throw new AppError("كلمة مرور حسابات الإدارة لا تُغيَّر بهذا الكود", 403, "RESET_ACCOUNT");
  if (!user.active) throw new AppError("هذا الحساب غير مفعل. تواصل مع إدارة المركز.", 403, "RESET_ACCOUNT");
  return user;
}
const assertResetEnabled = () => {
  if (!resetCode.enabled()) throw new AppError("استعادة كلمة المرور بالكود غير مفعّلة حاليًا. تواصل مع إدارة المركز", 403, "RESET_DISABLED");
};

// POST /api/auth/reset-password/check { phone, code } (بدون دخول): شاشة الكود، قبل كتابة كلمة المرور الجديدة.
// لا تغيّر شيئًا ولا تفتح جلسة؛ الحفظ يتحقق من الكود مرة أخرى.
exports.checkResetCode = catchAsync(async (req, res) => {
  assertResetEnabled();
  if (await accountForReset(req, res)) res.json({ success: true });
});

// POST /api/auth/reset-password { phone, code, newPassword } (بدون دخول)
exports.resetPassword = catchAsync(async (req, res) => {
  assertResetEnabled();
  const { phone, newPassword } = req.body || {};
  assertPassword(newPassword, "كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف");
  const user = await accountForReset(req, res);
  if (!user) return;

  user.password = newPassword;
  user.mustChangePassword = false;
  user.tempPasswordIssuedAt = null;
  // كل الأجهزة المفتوحة بكلمة المرور القديمة تخرج
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  user.refreshToken = undefined;
  await user.save();
  limiter.recordLoginSuccess(req, normalizePhone(phone) || phone.trim());
  await audit.record(user, {
    action: "user.password_reset_code", entity: { type: "user", id: user._id, label: user.name },
    summary: "تغيير كلمة المرور بكود الاستعادة من شاشة الدخول",
  });
  const admins = await User.find({ role: "admin", active: true }).select("_id").lean();
  await notify([
    { user: user._id, type: "account", key: `account_password:${user._id}:${user.tokenVersion}`, title: "تم تغيير كلمة المرور", body: "تم تغيير كلمة مرور حسابك بكود الاستعادة. إذا لم تطلب ذلك، تواصل مع إدارة المركز فورًا.", link: "/dashboard/account" },
    ...admins.map((admin) => ({ user: admin._id, type: "account", key: `password_reset:${user._id}:${user.tokenVersion}`, title: "تغيير كلمة مرور بكود الاستعادة", body: `تم تغيير كلمة مرور ${user.name}.`, link: "/dashboard/audit" })),
  ]);
  res.json({ success: true, message: "تم تغيير كلمة المرور. ادخل بها الآن" });
});
