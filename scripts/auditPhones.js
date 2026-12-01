// فحص قراءة فقط: هل توجد حسابات أرقامها مخزنة بصيغة غير موحدة، أو يتعارض رقمان بعد التوحيد؟
// لا يعدّل أي بيانات. الأرقام تُعرض مخفية جزئيًا. الاستخدام: node scripts/auditPhones.js
require("dotenv").config({ path: "config/.env" });
const mongoose = require("mongoose");
const { dbConnection } = require("../config/db");
const User = require("../models/userModel");
const { normalizePhone, isEgyptianPhone } = require("../utils/accounts");

const mask = (phone) => (phone.length > 4 ? `${"*".repeat(phone.length - 4)}${phone.slice(-4)}` : "****");

async function main() {
  await dbConnection();
  const users = await User.find().select("phone role").lean();
  const byNormalized = new Map();
  const notNormalized = [];
  const invalid = [];

  users.forEach((user) => {
    const normalized = normalizePhone(user.phone);
    if (normalized !== user.phone) notNormalized.push(user);
    if (!isEgyptianPhone(normalized)) invalid.push(user);
    if (!byNormalized.has(normalized)) byNormalized.set(normalized, []);
    byNormalized.get(normalized).push(user);
  });
  const collisions = [...byNormalized.values()].filter((list) => list.length > 1);

  console.log(`Accounts: ${users.length}`);
  console.log(`Stored in non-normalized form: ${notNormalized.length}`);
  notNormalized.forEach((u) => console.log(`  ${u._id} (${u.role}) ${mask(u.phone)} -> ${mask(normalizePhone(u.phone))}`));
  console.log(`Invalid after normalization: ${invalid.length}`);
  invalid.forEach((u) => console.log(`  ${u._id} (${u.role}) ${mask(u.phone)}`));
  console.log(`Collisions after normalization: ${collisions.length}`);
  collisions.forEach((list) => console.log(`  ${list.map((u) => `${u._id} (${u.role})`).join(" <-> ")}`));
  console.log("No changes were made.");
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
