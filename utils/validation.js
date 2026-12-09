const AppError = require("./appError");
const { normalizePhone, isEgyptianPhone } = require("./accounts");

// حدود منطقية لأطوال المدخلات النصية الحساسة
const LIMITS = {
  phone: 32,
  password: 128,
  token: 2048,
};

const PASSWORD_MIN_LENGTH = 8;

// نص فعلي (مش object أو array أو null) وطوله في الحدود
const isString = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max;

// رقم الهاتف لأي حساب: يتوحّد ثم يتحقق أنه رقم مصري صحيح
function parsePhone(value, message = "رقم الهاتف غير صحيح") {
  if (typeof value !== "string" && typeof value !== "number") throw new AppError(message, 400);
  if (String(value).length > LIMITS.phone) throw new AppError(message, 400);
  const phone = normalizePhone(value);
  if (!isEgyptianPhone(phone)) throw new AppError(message, 400);
  return phone;
}

// سياسة كلمة المرور الموحدة (إنشاء / تغيير / تعيين من الإدارة)
function assertPassword(value, message = `كلمة المرور يجب ألا تقل عن ${PASSWORD_MIN_LENGTH} أحرف`) {
  if (typeof value !== "string" || value.length < PASSWORD_MIN_LENGTH || value.length > LIMITS.password) {
    throw new AppError(message, 400);
  }
  return value;
}

// معرّف MongoDB كنص صالح — يمنع تمرير objects ({ $ne: null }) داخل الاستعلامات
function assertObjectId(value, message = "المعرّف غير صحيح") {
  if (typeof value !== "string" || !/^[a-f\d]{24}$/i.test(value)) {
    throw new AppError(message, 400);
  }
  return value;
}

// طبقة دفاع إضافية: رفض أي مفاتيح تبدأ بـ $ أو فيها نقطة داخل جسم الطلب.
// الطلبات المشروعة في النظام لا تحتوي مفاتيح بهذا الشكل.
function hasOperatorKeys(value, depth = 0) {
  if (depth > 20) return true;
  if (Array.isArray(value)) return value.some((item) => hasOperatorKeys(item, depth + 1));
  if (value && typeof value === "object") {
    return Object.keys(value).some((key) => key.startsWith("$") || key.includes(".")
      || hasOperatorKeys(value[key], depth + 1));
  }
  return false;
}

const rejectOperatorKeys = (req, res, next) => {
  if (hasOperatorKeys(req.body)) return next(new AppError("البيانات المرسلة غير صالحة", 400));
  next();
};

module.exports = {
  LIMITS,
  PASSWORD_MIN_LENGTH,
  isString,
  parsePhone,
  assertPassword,
  assertObjectId,
  hasOperatorKeys,
  rejectOperatorKeys,
};
