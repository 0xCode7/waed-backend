const mongoose = require("mongoose");

// أنواع البرامج — تديرها الإدارة من اللوحة (ليست ثابتة في الكود)
const programTypeSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 60 },
  description: { type: String, trim: true, maxlength: 200 },
  active: { type: Boolean, default: true },
  order: { type: Number, default: 0 },
}, { timestamps: true });

programTypeSchema.index({ name: 1 }, { unique: true });

const DEFAULT_TYPES = ["حفظ", "مراجعة", "تأسيس", "تصحيح تلاوة", "إجازة وسند", "إعداد معلمين", "برنامج مكثف", "برنامج عام"];

module.exports = mongoose.model("ProgramType", programTypeSchema);
module.exports.DEFAULT_TYPES = DEFAULT_TYPES;
