// تشغيل يدوي لتنظيف المرفقات. الافتراضي: Dry Run (لا يحذف شيئًا).
//   node scripts/cleanupUploads.js            → يعرض الخطة
//   node scripts/cleanupUploads.js --apply    → ينفذ (بنفس قفل المهمة المجدولة لمنع التداخل)
require("dotenv").config({ path: "config/.env", quiet: true });
const mongoose = require("mongoose");
const { dbConnection } = require("../config/db");
const { runLocked } = require("../utils/jobs");
const cleanup = require("../utils/uploadCleanup");

(async () => {
  const apply = process.argv.includes("--apply");
  await dbConnection();
  const result = await runLocked("upload-cleanup", () => cleanup.run({ apply }));
  if (!result.ran) console.log("مهمة تنظيف أخرى تعمل الآن — لم يتم التشغيل.");
  else console.log(JSON.stringify(result.summary ?? result, null, 2));
  await mongoose.disconnect();
  process.exit(result.status === "failed" ? 1 : 0);
})().catch((error) => { console.error(error.message); process.exit(1); });
