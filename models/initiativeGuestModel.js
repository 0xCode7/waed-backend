const mongoose = require("mongoose");

// مشارك في مبادرة مفتوحة للجميع من الموقع العام (بدون حساب).
// الجهاز يحتفظ برمز عشوائي، ولا يُحفظ هنا إلا بصمته. الاسم والهاتف للإدارة فقط ولا يظهران للعامة.
const initiativeGuestSchema = new mongoose.Schema({
  initiative: { type: mongoose.Schema.Types.ObjectId, ref: "Initiative", required: true },
  name: { type: String, required: true, trim: true, maxlength: 60 },
  phone: { type: String, trim: true, maxlength: 20 },
  tokenHash: { type: String, required: true, select: false },
  days: [{ type: String, match: /^\d{4}-\d{2}-\d{2}$/ }],
}, { timestamps: true });

initiativeGuestSchema.index({ tokenHash: 1 }, { unique: true });
initiativeGuestSchema.index({ initiative: 1, createdAt: -1 });

module.exports = mongoose.model("InitiativeGuest", initiativeGuestSchema);
