// أيام انعقاد الحلقة: الحقل المنظم days (0 = الأحد ... 6 = السبت)،
// ولو فاضي بنستنتج الأيام من نص المواعيد القديم ("السبت 4 م، الاثنين 4 م") بدون إعادة إدخال.
const DAY_NAMES = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

const normalize = (value) => String(value || "")
  .replace(/[ً-ٟ]/g, "")
  .replace(/[أإآ]/g, "ا")
  .replace(/ة/g, "ه")
  .replace(/ى/g, "ي");

const NORMALIZED = DAY_NAMES.map(normalize);

function parseDays(scheduleText) {
  const text = normalize(Array.isArray(scheduleText) ? scheduleText.join(" ") : scheduleText);
  // مقارنة كلمات كاملة (مش جزء من كلمة: "واحد" ليست "الأحد")، مع أو بدون "ال"
  const tokens = text.split(/[^\u0621-\u064A]+/).filter(Boolean)
    .flatMap((token) => (token.startsWith("و") && token.length > 3 ? [token, token.slice(1)] : [token]));
  const found = new Set();
  NORMALIZED.forEach((name, index) => {
    // "أحد" بدون "ال" كلمة شائعة (واحد/أحد) فلا تُعتبر يومًا إلا بصيغة "الأحد"
    const bare = index === 0 ? null : name.slice(2);
    if (tokens.some((token) => token === name || token === bare)) found.add(index);
  });
  return [...found].sort((a, b) => a - b);
}

function effectiveDays(halaqa) {
  if (Array.isArray(halaqa?.days) && halaqa.days.length) return [...halaqa.days].sort((a, b) => a - b);
  return parseDays(halaqa?.schedule);
}

function normalizeDays(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return null;
  const days = [...new Set(value.map(Number))];
  if (days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) return null;
  return days.sort((a, b) => a - b);
}

module.exports = { DAY_NAMES, parseDays, effectiveDays, normalizeDays };
