const mongoose = require("mongoose");

// تفضيلات المستخدم في تطبيق الهاتف (علامات المصحف، المظهر، الأذكار...): سجل واحد لكل مستخدم.
// القيمة محفوظة نص JSON كما أرسلها التطبيق: الخادم لا يفسرها، ولا تصل أي مفاتيح منها لاستعلام.
const userPreferenceSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
  items: {
    type: Map,
    of: new mongoose.Schema({ json: { type: String, required: true }, at: { type: Number, required: true } }, { _id: false }),
    default: {},
  },
});

module.exports = mongoose.model("UserPreference", userPreferenceSchema);
