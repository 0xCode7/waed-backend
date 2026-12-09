const mongoose = require("mongoose");

// قفل مهمة مجدولة: يضمن تشغيل نسخة واحدة فقط من كل مهمة حتى مع أكثر من عملية (أو تشغيل يدوي متزامن)
const jobLockSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true },
  holder: { type: String, required: true },
  expiresAt: { type: Date, required: true },
}, { timestamps: true });

module.exports = mongoose.model("JobLock", jobLockSchema);
