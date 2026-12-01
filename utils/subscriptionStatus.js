// منطق حالة الاشتراك (دوال نقية بدون قاعدة بيانات علشان تتختبر بسهولة).
// الاشتراك شهري افتراضيًا: كل دفعة بتمد موعد التجديد بعدد الشهور اللي بتغطيها.

const DAY = 24 * 60 * 60 * 1000;
const DUE_SOON_DAYS = 3; // يبقى "مستحق" قبل موعد التجديد بـ 3 أيام
const GRACE_DAYS = 7; // بعد موعد التجديد بأسبوع يبقى "متأخر"

const startOfDay = (value) => {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date;
};

function addMonths(value, months) {
  const date = new Date(value);
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + months);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, lastDay));
  return date;
}

function netAmount(subscription) {
  const percent = subscription.discount?.percent || 0;
  return Math.round(subscription.amount * (1 - percent / 100));
}

// عدد الشهور غير المدفوعة لحد النهارده (موعد التجديد نفسه = شهر واحد مستحق)
function unpaidPeriods(renewalDate, now) {
  const today = startOfDay(now);
  let periods = 0;
  let cursor = startOfDay(renewalDate);
  while (cursor <= today && periods < 120) {
    periods += 1;
    cursor = addMonths(cursor, 1);
  }
  return periods;
}

function computeStatus(subscription, now = new Date()) {
  if (subscription.state && subscription.state !== "active") return subscription.state;
  const today = startOfDay(now);
  const renewal = startOfDay(subscription.renewalDate);
  const daysLeft = Math.round((renewal - today) / DAY);
  if (daysLeft > DUE_SOON_DAYS) return "active";
  if (daysLeft >= -GRACE_DAYS) return "due";
  return "overdue";
}

function computeDueAmount(subscription, now = new Date()) {
  const status = computeStatus(subscription, now);
  if (status !== "due" && status !== "overdue") return 0;
  return netAmount(subscription) * Math.max(1, unpaidPeriods(subscription.renewalDate, now));
}

const formatPayment = (payment) => ({
  id: payment._id,
  date: payment.date,
  amount: payment.amount,
  method: payment.method,
  monthsCovered: payment.monthsCovered,
  notes: payment.notes || null,
});

// الشكل اللي الفرونت مستنيه في PaymentCard / SubscriptionSummaryCard
function summarizeSubscription(subscription, payments = [], now = new Date()) {
  if (!subscription) return null;
  const history = [...payments]
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .map(formatPayment);
  const discount = subscription.discount?.percent
    ? { label: subscription.discount.label || "خصم", percent: subscription.discount.percent }
    : null;

  return {
    id: subscription._id,
    status: computeStatus(subscription, now),
    state: subscription.state || "active",
    plan: subscription.plan,
    baseAmount: subscription.amount,
    amount: netAmount(subscription),
    startDate: subscription.startDate,
    renewalDate: subscription.renewalDate,
    discount,
    dueAmount: computeDueAmount(subscription, now),
    lastPayment: history[0] || null,
    history,
    notes: subscription.notes || null,
  };
}

module.exports = {
  DUE_SOON_DAYS,
  GRACE_DAYS,
  addMonths,
  netAmount,
  unpaidPeriods,
  computeStatus,
  computeDueAmount,
  summarizeSubscription,
};
