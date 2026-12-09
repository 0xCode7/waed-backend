const mongoose = require("mongoose");

// إعدادات تشغيلية تديرها الإدارة (مثل تذكيرات الواجبات). القيمة تُتحقق منها في الـcontroller.
const settingSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  value: { type: mongoose.Schema.Types.Mixed, required: true },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
}, { timestamps: true });

module.exports = mongoose.model("Setting", settingSchema);
