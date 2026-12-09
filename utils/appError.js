class AppError extends Error {
  // code: معرّف ثابت اختياري للواجهة (مثل PASSWORD_CHANGE_REQUIRED)
  constructor(message, statusCode, code) {
    super(message);
    this.statusCode = statusCode;
    this.status = `${statusCode}`.startsWith("4") ? "fail" : "error";
    this.code = code;
    this.isOperational = true;

    Error.captureStackTrace(this, this.constructor);
  }
}

module.exports = AppError;
