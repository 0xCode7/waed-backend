const crypto = require("crypto");
const jwt = require("jsonwebtoken");

// v = tokenVersion للمستخدم؛ لما يتغير، كل التوكنات القديمة تبقى غير صالحة
exports.generateToken = (id, v = 0) => {
  return jwt.sign({ id, v }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || "1d",
  });
};

exports.generateRefreshToken = (id, v = 0) => {
  return jwt.sign({ id, v, jti: crypto.randomUUID() }, process.env.JWT_REFRESH_SECRET, {
    expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || "30d",
  });
};
