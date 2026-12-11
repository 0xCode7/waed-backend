const mongoose = require("mongoose");

// صور الموقع العام. الملف في UPLOAD_DIR (chatStorage) — يُعرض للعامة فقط بعد فحص سليم وإذا كان مستخدمًا في محتوى منشور.
const siteMediaSchema = new mongoose.Schema({
  uploader: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  mime: { type: String, enum: ["image/jpeg", "image/png", "image/webp"], required: true },
  size: { type: Number, required: true },
  storageKey: { type: String, required: true, unique: true },
  scanStatus: { type: String, enum: ["pending", "clean", "infected", "failed"], default: "pending" },
  scanResult: { type: String, trim: true, maxlength: 200, default: null },
  scannedAt: { type: Date, default: null },
}, { timestamps: { createdAt: true, updatedAt: false } });

module.exports = mongoose.model("SiteMedia", siteMediaSchema);
