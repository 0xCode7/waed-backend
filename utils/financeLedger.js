// قراءة الدفتر المالي من قاعدة البيانات (مستحقات + دفعات → أرصدة) — مصدر واحد للإدارة وولي الأمر والتقارير.
const Setting = require("../models/settingModel");
const Payment = require("../models/paymentModel");
const { Charge } = require("../models/financeModels");
const { allocate } = require("./ledger");
const { today, dayOf } = require("./dates");

const SETTINGS_KEY = "finance.settings";
// قيم بداية قابلة للتعديل من الإعدادات. خصم الإخوة معطل حتى تحدده الإدارة صراحة.
const DEFAULT_SETTINGS = Object.freeze({
  dueDayOfMonth: 1,
  graceDays: 7,
  paymentMethods: ["نقدًا في المركز", "تحويل بنكي", "محفظة إلكترونية"],
  expenseCategories: ["إيجار", "مرافق وفواتير", "أدوات ومستلزمات", "صيانة", "أخرى"],
  sibling: { enabled: false, rules: [] },
});

async function loadSettings() {
  const doc = await Setting.findOne({ key: SETTINGS_KEY }).lean();
  return { ...DEFAULT_SETTINGS, ...(doc?.value || {}), sibling: { ...DEFAULT_SETTINGS.sibling, ...(doc?.value?.sibling || {}) } };
}

// يوم الدفعة (الدفعات القديمة قبل الدفتر بدون day)
const paymentDay = (payment) => payment.day || dayOf(payment.date);

// أرصدة مجموعة طلاب: Map(studentId → allocate result)
async function ledgersFor(studentIds, { settings, asOf } = {}) {
  const cfg = settings || (await loadSettings());
  const ids = studentIds.map(String);
  const [charges, payments] = await Promise.all([
    Charge.find({ student: { $in: ids }, status: "active" }).lean(),
    Payment.find({ student: { $in: ids }, status: { $ne: "voided" } }).lean(),
  ]);
  const by = (list) => list.reduce((map, item) => {
    const key = String(item.student);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
    return map;
  }, new Map());
  const chargeMap = by(charges);
  const paymentMap = by(asOf ? payments.filter((p) => paymentDay(p) <= asOf) : payments);
  const todayDay = asOf || today();
  return new Map(ids.map((id) => [id, allocate(
    (chargeMap.get(id) || []).filter((c) => !asOf || c.dueDay <= asOf),
    paymentMap.get(id) || [],
    { today: todayDay, graceDays: cfg.graceDays },
  )]));
}

const ledgerFor = async (studentId, options) => (await ledgersFor([studentId], options)).get(String(studentId));

// حالة الاشتراك من الدفتر متى وُجدت مستحقات
function ledgerStatus(subscriptionState, ledger) {
  if (subscriptionState && subscriptionState !== "active") return subscriptionState;
  if (ledger.overdueMinor > 0) return "overdue";
  if (ledger.dueMinor > 0) return "due";
  return "active";
}

module.exports = { SETTINGS_KEY, DEFAULT_SETTINGS, loadSettings, ledgersFor, ledgerFor, ledgerStatus, paymentDay };
