const crypto = require("crypto");

const arabicDigits = "٠١٢٣٤٥٦٧٨٩";
const persianDigits = "۰۱۲۳۴۵۶۷۸۹";

function convertDigits(value) {
  return String(value ?? "")
    .replace(/[٠-٩]/g, (digit) => arabicDigits.indexOf(digit))
    .replace(/[۰-۹]/g, (digit) => persianDigits.indexOf(digit));
}

function normalizePhone(value) {
  let phone = convertDigits(value);
  if (/^\d+\.0$/.test(phone)) phone = phone.slice(0, -2);
  phone = phone.replace(/\D/g, "");
  if (phone.startsWith("0020")) phone = `0${phone.slice(4)}`;
  else if (phone.startsWith("20")) phone = `0${phone.slice(2)}`;
  if (phone.startsWith("1") && phone.length === 10) phone = `0${phone}`;
  return phone;
}

function isEgyptianPhone(phone) {
  const mobile = /^01[0125]\d{8}$/;
  const landline = /^0(?:2\d{8}|[3-9]\d{7,8})$/;
  return mobile.test(phone) || landline.test(phone);
}

function generateTemporaryPassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(12);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const publicUser = (user) => ({
  _id: user._id,
  name: user.name,
  phone: user.phone,
  role: user.role,
  gender: user.gender,
  active: user.active,
  mustChangePassword: user.mustChangePassword,
  passwordChangeRequired: Boolean(user.mustChangePassword && user.tempPasswordIssuedAt),
  permissions: user.permissions || [],
  navOrder: user.navOrder || [],
  createdAt: user.createdAt,
});

module.exports = {
  convertDigits,
  normalizePhone,
  isEgyptianPhone,
  generateTemporaryPassword,
  escapeRegex,
  publicUser,
};
