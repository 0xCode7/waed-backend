// أكواد استعادة كلمة المرور. الآن: كود أو أكثر عند إدارة المركز، محفوظة على الخادم فقط (PASSWORD_RESET_CODE، بينها فاصلة أو مسافة).
// أي واحد منها يكفي. الأكواد القصيرة تُخمَّن، فالحماية في حد المحاولات (utils/rateLimiter.js).
// عند تفعيل الإيميل يُضاف هنا كود لكل طلب، والمسار والواجهة كما هما.
const crypto = require("crypto");

const MIN_DIGITS = 4;
const latin = (value) => String(value ?? "")
  .replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
  .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
const digits = (value) => latin(value).replace(/\D/g, "");
// كود أقصر من الحد يُبطل القائمة كلها: غالبًا خطأ في الكتابة
const parse = (value) => {
  const codes = [...new Set(latin(value).split(/\D+/).filter(Boolean))];
  return codes.every((code) => code.length >= MIN_DIGITS) ? codes : [];
};
const digest = (value) => crypto.createHash("sha256").update(value).digest();

const enabled = () => parse(process.env.PASSWORD_RESET_CODE).length > 0;
const matches = (value) => {
  if (typeof value !== "string" || value.length > 64) return false;
  const given = digest(digits(value));
  // كل الأكواد تُقارن دائمًا، فزمن الرد لا يكشف شيئًا
  return parse(process.env.PASSWORD_RESET_CODE).map((code) => crypto.timingSafeEqual(given, digest(code))).includes(true);
};

module.exports = { enabled, matches, parse };
