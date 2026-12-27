// كود استعادة كلمة المرور. الآن: كود واحد عند إدارة المركز، محفوظ على الخادم فقط (PASSWORD_RESET_CODE).
// عند تفعيل الإيميل يُضاف هنا كود لكل طلب، والمسار والواجهة كما هما.
const crypto = require("crypto");

const MIN_DIGITS = 10;
const digits = (value) => String(value ?? "")
  .replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
  .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
  .replace(/\D/g, "");
const digest = (value) => crypto.createHash("sha256").update(value).digest();

// كود قصير يُخمَّن: الخدمة تبقى مقفولة
const serverCode = () => { const code = digits(process.env.PASSWORD_RESET_CODE); return code.length >= MIN_DIGITS ? code : ""; };
const enabled = () => Boolean(serverCode());
const matches = (value) => {
  const code = serverCode();
  if (!code || typeof value !== "string" || value.length > 64) return false;
  return crypto.timingSafeEqual(digest(digits(value)), digest(code));
};

module.exports = { enabled, matches, digits, MIN_DIGITS };
