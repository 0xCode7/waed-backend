// منطق الدفتر المالي (دوال نقية بدون قاعدة بيانات — مختبرة بأرقام متوقعة).
// المستحقات (Charges) منفصلة عن المقبوضات (Payments). الرصيد = مجموع المستحقات الفعالة − مجموع الدفعات الفعالة.
// توزيع الدفعات على المستحقات يُحسب دائمًا (FIFO حسب تاريخ الاستحقاق) ولا يُخزن، فلا يمكن احتساب دفعة مرتين.
const { applyBp, legacyMinor } = require("./money");

const isActive = (doc) => (doc.status || "active") === "active";
const paymentMinor = (payment) => (Number.isInteger(payment.amountMinor) ? payment.amountMinor : legacyMinor(payment.amount));

// الخصومات على مستحق: كل نسبة تُحسب على القيمة الأصلية ثم تُجمع (لا خصم على خصم ولا احتساب مكرر)،
// والإعفاء الكامل يجعل الصافي صفرًا. المجموع لا يتجاوز القيمة الأصلية.
function computeDiscounts({ grossMinor, planBp = 0, planLabel = "خصم", siblingBp = 0, exemptionBp = 0, exemptionLabel = "إعفاء", fixedMinor = 0 }) {
  const items = [];
  if (planBp) items.push({ kind: "plan", label: planLabel, bp: planBp, amountMinor: applyBp(grossMinor, planBp) });
  if (siblingBp) items.push({ kind: "sibling", label: "خصم الإخوة", bp: siblingBp, amountMinor: applyBp(grossMinor, siblingBp) });
  if (exemptionBp) items.push({ kind: "exemption", label: exemptionLabel, bp: exemptionBp, amountMinor: applyBp(grossMinor, exemptionBp) });
  if (fixedMinor) items.push({ kind: "fixed", label: "خصم ثابت", amountMinor: fixedMinor });
  let remaining = grossMinor;
  const discounts = items.map((item) => {
    const amountMinor = Math.min(item.amountMinor, remaining);
    remaining -= amountMinor;
    return { ...item, amountMinor };
  }).filter((item) => item.amountMinor > 0);
  return { grossMinor, discounts, discountMinor: grossMinor - remaining, netMinor: remaining };
}

// نسبة خصم الإخوة حسب ترتيب الطالب بين إخوته (1 = الأول بدون خصم) وقواعد الإعدادات
function siblingBpFor(rank, sibling) {
  if (!sibling?.enabled || rank < 2) return 0;
  const rules = [...(sibling.rules || [])].sort((a, b) => b.fromChild - a.fromChild);
  return rules.find((rule) => rank >= rule.fromChild)?.bp || 0;
}

// ترتيب الإخوة: الأعلى رسومًا أولًا (يدفع كاملًا)، وعند التساوي الأقدم تسجيلًا
function rankSiblings(entries) {
  const sorted = [...entries].sort((a, b) => (b.grossMinor - a.grossMinor) || (new Date(a.createdAt) - new Date(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
  return new Map(sorted.map((entry, index) => [String(entry.id), index + 1]));
}

// FIFO: الدفعات (بترتيب تاريخها) تغطي المستحقات الأقدم استحقاقًا أولًا
function allocate(charges, payments, { today, graceDays = 0 } = {}) {
  const active = charges.filter(isActive)
    .sort((a, b) => a.dueDay.localeCompare(b.dueDay) || (new Date(a.createdAt) - new Date(b.createdAt)) || String(a._id).localeCompare(String(b._id)));
  const paid = payments.filter(isActive);
  const totalPaid = paid.reduce((sum, p) => sum + paymentMinor(p), 0);
  let pool = totalPaid;
  const rows = active.map((charge) => {
    const covered = Math.min(pool, charge.netMinor);
    pool -= covered;
    const remainingMinor = charge.netMinor - covered;
    let status = remainingMinor === 0 ? "paid" : covered > 0 ? "partial" : "open";
    if (remainingMinor > 0 && today && addDaysStr(charge.dueDay, graceDays) < today) status = covered > 0 ? "partial_overdue" : "overdue";
    return { charge, paidMinor: covered, remainingMinor, status };
  });
  const totalCharged = active.reduce((sum, c) => sum + c.netMinor, 0);
  const balanceMinor = totalCharged - totalPaid;
  const overdueMinor = rows.filter((r) => r.status.endsWith("overdue")).reduce((sum, r) => sum + r.remainingMinor, 0);
  return {
    rows,
    totalChargedMinor: totalCharged,
    totalPaidMinor: totalPaid,
    balanceMinor,
    dueMinor: Math.max(0, balanceMinor),
    creditMinor: Math.max(0, -balanceMinor),
    overdueMinor,
  };
}

function addDaysStr(day, count) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

// ===== الفترات =====
const CYCLE_MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };
const monthIndex = (key) => Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1;
const monthKeyOf = (day) => day.slice(0, 7);

// هل يُستحق على الاشتراك رسم في الشهر periodKey (YYYY-MM)؟ الدورية من شهر البداية.
function isBillingMonth(cycle, startDay, periodKey) {
  if (cycle === "once") return false;
  const step = CYCLE_MONTHS[cycle] || 1;
  const diff = monthIndex(periodKey) - monthIndex(monthKeyOf(startDay));
  return diff >= 0 && diff % step === 0;
}

// يوم الاستحقاق داخل الشهر (يُقص لآخر الشهر)
function dueDayIn(periodKey, dayOfMonth = 1) {
  const [y, m] = periodKey.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${periodKey}-${String(Math.min(Math.max(1, dayOfMonth), last)).padStart(2, "0")}`;
}

const lastDayOf = (periodKey) => dueDayIn(periodKey, 31);

module.exports = {
  isActive, paymentMinor, computeDiscounts, siblingBpFor, rankSiblings, allocate, addDaysStr,
  CYCLE_MONTHS, monthIndex, monthKeyOf, isBillingMonth, dueDayIn, lastDayOf,
};
