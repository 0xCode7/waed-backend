// «فارس الحلقة» لكل جلسة: المنصة تقترح، والمعلم يأكد أو يغيّر قبل ما ينزل الغرفة.
// دوال نقية علشان تتختبر من غير قاعدة بيانات.
const { ATTENDED } = require("./education");

const MAX_TOTAL = 50;
const MAX_KNIGHTS = 5;

// الحد الأدنى للنقط (من إعداد الحلقة). مش متحدد = أي مجموع أكبر من صفر
function parseMinScore(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_TOTAL) throw new Error(`الحد الأدنى رقم صحيح من 1 لـ ${MAX_TOTAL}`);
  return n;
}

// المواظبة والفجر بيتحسبوا لوحدهم؛ الطالب ما يتقترحش قبل ما المعلم يسجل له تسميع أو تقييم
const AUTOMATIC_ITEMS = ["punctuality", "fajr"];
const ratedTotal = (daily) => (daily?.items?.some((item) => !AUTOMATIC_ITEMS.includes(item.key) && !item.missing && !item.skipped) ? daily.total : null);

// rows = [{ student, attendance, total }] → صاحب (أو أصحاب) أعلى مجموع بشرط الحد الأدنى
function suggestKnights(rows, minScore = null) {
  const floor = Math.max(1, minScore || 1);
  const eligible = rows.filter((row) => ATTENDED.includes(row.attendance) && Number.isFinite(row.total) && row.total >= floor);
  if (!eligible.length) return [];
  const top = Math.max(...eligible.map((row) => row.total));
  const winners = eligible.filter((row) => row.total === top).map((row) => String(row.student));
  // تعادل كبير (أكتر من 5) = مفيش تميّز واضح؛ المعلم يختار بنفسه
  return winners.length > MAX_KNIGHTS ? [] : winners;
}

// فرسان الجلسة المعتمدين في الإحصائيات: اختيار المعلم لو اتحدد، وإلا أعلى مجموع (السلوك القديم)
function effectiveKnights(session, rows, fallback) {
  if (session?.knight?.status === "confirmed") return (session.knight.students || []).map(String);
  if (session?.knight?.status === "skipped") return [];
  return fallback(rows);
}

module.exports = { MAX_TOTAL, MAX_KNIGHTS, parseMinScore, ratedTotal, suggestKnights, effectiveKnights };
