const mongoose = require("mongoose");

// آخر موضع قراءة في المصحف لكل مستخدم (سجل واحد لكل مستخدم)
const quranPositionSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
  page: { type: Number, required: true, min: 1, max: 604 },
  surah: { type: Number, min: 1, max: 114 },
  ayah: { type: Number, min: 1, max: 286 },
}, { timestamps: { createdAt: false, updatedAt: true } });

module.exports = mongoose.model("QuranPosition", quranPositionSchema);
