// منطق حالة الاشتراك (دوال نقية بدون قاعدة بيانات علشان تتختبر بسهولة).
// الحالة (فعال/مستحق/متأخر) تُحسب من موعد التجديد بتوقيت المركز. المبالغ بالقروش داخليًا (utils/money).
// المبلغ المستحق: من الدفتر المالي (مستحقات − مدفوعات) متى وُجدت مستحقات للطالب؛
// وإلا تقدير قديم من موعد التجديد (للاشتراكات التي لم تُولَّد لها مستحقات بعد).
const { dayOf } = require("./dates");
const { legacyMinor, toPounds, percentToBp } = require("./money");
const { computeDiscounts, paymentMinor, isActive } = require("./ledger");

const DUE_SOON_DAYS = 3; // يبقى "مستحق" قبل موعد التجديد بـ 3 أيام
const GRACE_DAYS = 7; // بعد موعد التجديد بأسبوع يبقى "متأخر"
const DAY_MS = 24 * 60 * 60 * 1000;

// يوم التقويم بتوقيت المركز (وليس توقيت السيرفر)
const dayNumber = (value) => Math.round(new Date(`${dayOf(value)}T12:00:00Z`).getTime() / DAY_MS);

function addMonths(value, months) {
  const date = new Date(value);
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + months);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, lastDay));
  return date;
}

const grossMinorOf = (subscription) => (Number.isInteger(subscription.amountMinor) ? subscription.amountMinor : legacyMinor(subscription.amount));

// الصافي بالقروش بعد خصم الخطة والإعفاء والخصم الثابت (بدون خصم الإخوة — يُحسب عند توليد المستحقات)
function netMinor(subscription) {
  const safeBp = (value) => { try { return percentToBp(value); } catch { return Math.round(Number(value || 0) * 100); } };
  return computeDiscounts({
    grossMinor: grossMinorOf(subscription),
    planBp: safeBp(subscription.discount?.percent),
    exemptionBp: safeBp(subscription.exemption?.percent),
    fixedMinor: subscription.fixedDiscountMinor || 0,
  }).netMinor;
}

const netAmount = (subscription) => toPounds(netMinor(subscription));

// عدد الشهور غير المدفوعة لحد النهارده (موعد التجديد نفسه = شهر واحد مستحق)
function unpaidPeriods(renewalDate, now) {
  const today = dayNumber(now);
  let periods = 0;
  let cursor = new Date(renewalDate);
  while (dayNumber(cursor) <= today && periods < 120) {
    periods += 1;
    cursor = addMonths(cursor, 1);
  }
  return periods;
}

function computeStatus(subscription, now = new Date()) {
  if (subscription.state && subscription.state !== "active") return subscription.state;
  const daysLeft = dayNumber(subscription.renewalDate) - dayNumber(now);
  if (daysLeft > DUE_SOON_DAYS) return "active";
  if (daysLeft >= -GRACE_DAYS) return "due";
  return "overdue";
}

// تقدير قديم (بدون دفتر): صافي الشهر × الشهور غير المدفوعة
function computeDueAmount(subscription, now = new Date()) {
  const status = computeStatus(subscription, now);
  if (status !== "due" && status !== "overdue") return 0;
  return toPounds(netMinor(subscription) * Math.max(1, unpaidPeriods(subscription.renewalDate, now)));
}

const formatPayment = (payment) => ({
  id: payment._id,
  date: payment.date,
  amount: toPounds(paymentMinor(payment)),
  method: payment.method,
  monthsCovered: payment.monthsCovered,
  receiptNo: payment.receiptNo ?? null,
  notes: payment.notes || null,
});

// الشكل اللي الفرونت مستنيه في PaymentCard / SubscriptionSummaryCard
// ledger (اختياري): نتيجة allocate() لمستحقات الطالب ودفعاته
function summarizeSubscription(subscription, payments = [], now = new Date(), ledger = null) {
  if (!subscription) return null;
  const history = payments.filter(isActive)
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .map(formatPayment);
  const discount = subscription.discount?.percent
    ? { label: subscription.discount.label || "خصم", percent: subscription.discount.percent }
    : null;
  const fromLedger = Boolean(ledger && ledger.rows.length);

  // مع الدفتر: الحالة من الرصيد الفعلي (متأخر = مستحق تجاوز مهلة السماح)
  const state = subscription.state || "active";
  const ledgerState = !fromLedger || state !== "active" ? null
    : ledger.overdueMinor > 0 ? "overdue" : ledger.dueMinor > 0 ? "due" : "active";
  return {
    id: subscription._id,
    status: ledgerState || computeStatus(subscription, now),
    state: subscription.state || "active",
    plan: subscription.plan,
    cycle: subscription.cycle || "monthly",
    baseAmount: toPounds(grossMinorOf(subscription)),
    amount: netAmount(subscription),
    startDate: subscription.startDate,
    renewalDate: subscription.renewalDate,
    discount,
    exemption: subscription.exemption?.percent ? { percent: subscription.exemption.percent, reason: subscription.exemption.reason || null } : null,
    fixedDiscount: subscription.fixedDiscountMinor ? toPounds(subscription.fixedDiscountMinor) : 0,
    dueAmount: fromLedger ? toPounds(ledger.dueMinor) : computeDueAmount(subscription, now),
    credit: fromLedger ? toPounds(ledger.creditMinor) : 0,
    overdueAmount: fromLedger ? toPounds(ledger.overdueMinor) : null,
    dueSource: fromLedger ? "ledger" : "estimate",
    lastPayment: history[0] || null,
    history,
    notes: subscription.notes || null,
  };
}

module.exports = {
  DUE_SOON_DAYS,
  GRACE_DAYS,
  addMonths,
  grossMinorOf,
  netMinor,
  netAmount,
  unpaidPeriods,
  computeStatus,
  computeDueAmount,
  summarizeSubscription,
};
