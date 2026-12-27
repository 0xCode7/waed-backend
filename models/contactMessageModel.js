const mongoose = require("mongoose");

// رسالة من زائر (أو طالب) للمركز من «تواصل مع المركز». الرد يكون باتصال أو واتساب من الإدارة، ولا تُنشئ أي حساب.
const schema = new mongoose.Schema({
  number: { type: Number, required: true, unique: true },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  phone: { type: String, required: true, trim: true },
  message: { type: String, required: true, trim: true, maxlength: 1000 },
  status: { type: String, enum: ["new", "done"], default: "new" },
  handledBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  handledByName: String,
  handledAt: Date,
}, { timestamps: true });

schema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model("ContactMessage", schema);
