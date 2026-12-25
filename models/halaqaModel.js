const mongoose = require("mongoose");

const halaqaSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  teacher: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  // المشرف المتابع للحلقة (اختياري)
  supervisor: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  // نص المواعيد كما تكتبه الإدارة (للعرض)
  schedule: [{ type: String, trim: true }],
  // أيام الانعقاد المنظمة (0 = الأحد ... 6 = السبت). لو فاضية تُستنتج من نص المواعيد
  days: [{ type: Number, min: 0, max: 6 }],
  // وقت البداية HH:MM (اختياري، للعرض والترتيب)
  startTime: { type: String, trim: true, match: [/^([01]\d|2[0-3]):[0-5]\d$/, "وقت البداية غير صحيح"] },
  location: { type: String, trim: true },
  active: { type: Boolean, default: true },
  // ===== Phase 04: مجموعة برنامج متخصص (null = حلقة تقليدية) =====
  // المجموعة حلقة عادية مرتبطة ببرنامج، فتعمل الجلسات والحضور والمتابعة والواجبات كما هي.
  program: { type: mongoose.Schema.Types.ObjectId, ref: "Program", default: null },
  deliveryMode: { type: String, enum: ["in_person", "online", "hybrid"], default: "in_person" },
  // رابط اجتماع خارجي (Zoom/Meet...) — يظهر فقط للمصرح لهم. لا تُحفظ بيانات دخول.
  meetingLink: { type: String, trim: true, maxlength: 500 },
  // أقل مجموع (من 50) علشان الطالب يتقترح فارس الحلقة؛ فاضي = أي مجموع
  knightMinScore: { type: Number, min: 1, max: 50, default: null },
  capacity: { type: Number, min: 1, max: 1000 },
}, { timestamps: true });

halaqaSchema.index({ teacher: 1 });
halaqaSchema.index({ supervisor: 1 });
halaqaSchema.index({ program: 1 });

module.exports = mongoose.model("Halaqa", halaqaSchema);
