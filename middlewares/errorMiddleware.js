const AppError = require("../utils/appError");

exports.notFound = (req, res, next) => {
  next(new AppError("المسار المطلوب غير موجود", 404));
};

// الرسائل الداخلية (MongoDB / bcrypt / stack) لا تُعرض للمستخدم أبدًا
// eslint-disable-next-line no-unused-vars
exports.globalError = (err, req, res, next) => {
  let statusCode = 500;
  let message = "حدث خطأ غير متوقع. حاول مرة أخرى.";
  let code;

  if (err.isOperational) {
    statusCode = err.statusCode;
    message = err.message;
    code = err.code;
  } else if (err.name === "ValidationError") {
    statusCode = 400;
    // رسائل Mongoose الافتراضية إنجليزية وقد تحتوي القيمة المدخلة؛ نعرض فقط الرسائل العربية المكتوبة في الـschema
    const messages = Object.values(err.errors).map((item) => (
      /[؀-ۿ]/.test(item.message || "") ? item.message
        : item.kind === "required" ? "يوجد حقل مطلوب غير مكتمل" : "قيمة غير صحيحة في أحد الحقول"));
    message = [...new Set(messages)].join("، ");
  } else if (err.code === 11000) {
    statusCode = 400;
    message = "هذه البيانات مسجلة من قبل";
  } else if (err.name === "CastError") {
    statusCode = 400;
    message = "المعرّف أو القيمة غير صحيحة";
  } else if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError" || err.name === "NotBeforeError") {
    statusCode = 401;
    message = "انتهت الجلسة، سجّل الدخول مرة أخرى";
  } else if (err.type === "entity.parse.failed") {
    statusCode = 400;
    message = "البيانات المرسلة غير صالحة";
  } else if (err.type === "entity.too.large") {
    statusCode = 413;
    message = "حجم البيانات المرسلة أكبر من المسموح";
  }

  // تسجيل الأخطاء غير المتوقعة فقط، بدون جسم الطلب (قد يحتوي كلمات مرور)
  if (statusCode >= 500) {
    console.error(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl.split("?")[0]} →`, err.stack || err);
  }

  res.status(statusCode).json({ success: false, message, ...(code ? { code } : {}) });
};
