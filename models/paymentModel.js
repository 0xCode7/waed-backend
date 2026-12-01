const mongoose = require("mongoose");

const paymentSchema = new mongoose.Schema({
  subscription: { type: mongoose.Schema.Types.ObjectId, ref: "Subscription", required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true },
  amount: { type: Number, required: [true, "المبلغ مطلوب"], min: 0 },
  date: { type: Date, default: Date.now },
  method: { type: String, trim: true, default: "نقدًا في المركز" },
  monthsCovered: { type: Number, min: 0, max: 12, default: 1 },
  notes: { type: String, trim: true },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
}, { timestamps: true });

paymentSchema.index({ student: 1, date: -1 });

module.exports = mongoose.model("Payment", paymentSchema);
