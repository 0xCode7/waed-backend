const mongoose = require("mongoose");

// عدّادات تسلسلية (رقم الطلب) — زيادة ذرية بـ $inc
const counterSchema = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } }, { versionKey: false });
const Counter = mongoose.model("Counter", counterSchema);

async function nextSequence(name) {
  const doc = await Counter.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return doc.seq;
}

module.exports = Counter;
module.exports.nextSequence = nextSequence;
