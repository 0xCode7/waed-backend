// تمثيل مالي دقيق: كل المبالغ تُخزن وتُحسب بالقروش كأعداد صحيحة (minor units) لتجنب أخطاء Floating Point.
// المدخلات من الواجهة بالجنيه (رقم أو نص بحد أقصى منزلتين عشريتين) وتُحوَّل بالنص وليس بالضرب العشري.
const AppError = require("./appError");

const MAX_MINOR = 100_000_000_00; // 100 مليون جنيه حد أعلى منطقي لعملية واحدة
const AMOUNT_RE = /^(\d{1,9})(?:\.(\d{1,2}))?$/;

// "150.5" | 150.5 → 15050. يرفض القيم السالبة وأكثر من منزلتين عشريتين.
function toMinor(value, { label = "المبلغ", allowZero = false } = {}) {
  let text;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new AppError(`${label} غير صحيح`, 400);
    // تمثيل الرقم العشري القصير (150.5 → "150.5")؛ 0.1+0.2 ترفض لأنها أكثر من منزلتين
    text = String(value);
  } else if (typeof value === "string") {
    text = value.trim().replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[٫,]/g, ".");
  } else {
    throw new AppError(`${label} مطلوب`, 400);
  }
  const match = AMOUNT_RE.exec(text);
  if (!match) throw new AppError(`${label} غير صحيح (أرقام موجبة بحد أقصى قرشين)`, 400);
  const minor = Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
  if (!allowZero && minor === 0) throw new AppError(`${label} يجب أن يكون أكبر من صفر`, 400);
  if (minor > MAX_MINOR) throw new AppError(`${label} أكبر من المسموح`, 400);
  return minor;
}

// السجلات القديمة (قبل الدفتر) مخزنة بالجنيه كرقم عشري بمنزلتين كحد أقصى
const legacyMinor = (pounds) => (Number.isFinite(Number(pounds)) ? Math.round(Number(pounds) * 100) : 0);

// قيمة بالجنيه للعرض/الـAPI (رقم بمنزلتين)
const toPounds = (minor) => Number(((minor || 0) / 100).toFixed(2));

// نسبة مئوية (حتى منزلتين) → basis points صحيحة: 12.5% → 1250
function percentToBp(value, label = "النسبة") {
  if (value === undefined || value === null || value === "") return 0;
  const number = typeof value === "string" ? Number(value.trim()) : value;
  if (!Number.isFinite(number) || number < 0 || number > 100) throw new AppError(`${label} يجب أن تكون من 0 إلى 100`, 400);
  const bp = Math.round(number * 100);
  if (Math.abs(bp / 100 - number) > 1e-9) throw new AppError(`${label}: منزلتان عشريتان كحد أقصى`, 400);
  return bp;
}

// جزء نسبي من مبلغ بالتقريب لأقرب قرش (نصف القرش لأعلى) — عمليات صحيحة فقط
const applyBp = (minor, bp) => Math.floor((minor * bp + 5000) / 10000);

module.exports = { toMinor, legacyMinor, toPounds, percentToBp, applyBp, MAX_MINOR };
