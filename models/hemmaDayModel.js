const mongoose = require("mongoose");

// «يوم الهمة»: يوم (جمعة غالبًا) في الشهر يكتب فيه المعلم المطلوب لكل طالب، ويُنشر في غرفة الحلقة
// وتوصل لولي الأمر مهمة ابنه. بعد اليوم يسجّل المعلم النتيجة. لا يُحذف بعد النشر — الإلغاء حالة.
const HEMMA_RESULTS = ["done", "partial", "not_done"];

const hemmaDaySchema = new mongoose.Schema({
  halaqa: { type: mongoose.Schema.Types.ObjectId, ref: "Halaqa", required: true },
  day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  title: { type: String, trim: true, maxlength: 80, default: "يوم الهمة" },
  note: { type: String, trim: true, maxlength: 300 },
  items: [{
    _id: false,
    student: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true },
    task: { type: String, required: true, trim: true, maxlength: 200 },
    result: { type: String, enum: [...HEMMA_RESULTS, null], default: null },
  }],
  status: { type: String, enum: ["draft", "published", "cancelled"], default: "draft" },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  publishedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  publishedAt: Date,
}, { timestamps: true });

// يوم همة واحد لكل حلقة في نفس اليوم (غير الملغى)
hemmaDaySchema.index({ halaqa: 1, day: 1 }, { unique: true, partialFilterExpression: { status: { $in: ["draft", "published"] } } });

module.exports = mongoose.model("HemmaDay", hemmaDaySchema);
module.exports.HEMMA_RESULTS = HEMMA_RESULTS;
