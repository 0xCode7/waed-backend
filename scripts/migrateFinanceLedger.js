// ترحيل غير مدمر للدفتر المالي (آمن للإعادة والاستئناف):
//  - الدفعات القديمة: يضيف amountMinor (من amount بالجنيه) و day (يوم الدفع بتوقيت المركز) فقط إن كانا ناقصين.
//  - الاشتراكات: يضيف amountMinor فقط إن كان ناقصًا.
// لا يغيّر amount ولا التواريخ ولا يحذف أي سجل، ولا يولّد مستحقات (التوليد قرار إداري من الواجهة).
// افتراضيًا dry-run. للتنفيذ: node scripts/migrateFinanceLedger.js --apply
require("dotenv").config({ path: "config/.env" });
const mongoose = require("mongoose");
const { dbConnection } = require("../config/db");
const Payment = require("../models/paymentModel");
const Subscription = require("../models/subscriptionModel");
const { legacyMinor } = require("../utils/money");
const { dayOf } = require("../utils/dates");

const apply = process.argv.includes("--apply");

async function main() {
  await dbConnection();
  const payments = await Payment.find({ $or: [{ amountMinor: { $exists: false } }, { day: { $exists: false } }] }).select("amount amountMinor date day").lean();
  const subscriptions = await Subscription.find({ amountMinor: { $exists: false } }).select("amount").lean();
  const suspicious = payments.filter((p) => Math.abs(legacyMinor(p.amount) / 100 - p.amount) > 1e-9);
  console.log(`[finance-migration] mode=${apply ? "apply" : "dry-run"} payments=${payments.length} subscriptions=${subscriptions.length} amountsWithMoreThan2Decimals=${suspicious.length}`);
  if (!apply) return;
  let done = 0;
  for (const p of payments) {
    const set = {};
    if (p.amountMinor === undefined) set.amountMinor = legacyMinor(p.amount);
    if (!p.day) set.day = dayOf(p.date);
    // الشرط يمنع الكتابة فوق قيمة أضافها تشغيل سابق أو الكود الجديد
    await Payment.updateOne({ _id: p._id, ...(set.amountMinor !== undefined ? { amountMinor: { $exists: false } } : {}) }, { $set: set });
    done += 1;
  }
  for (const s of subscriptions) {
    await Subscription.updateOne({ _id: s._id, amountMinor: { $exists: false } }, { $set: { amountMinor: legacyMinor(s.amount) } });
    done += 1;
  }
  console.log(`[finance-migration] updated=${done}`);
}

main()
  .catch((error) => { console.error("[finance-migration] failed:", error.message); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
