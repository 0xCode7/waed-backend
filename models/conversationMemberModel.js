const mongoose = require("mongoose");

// عضوية في محادثة. لا تُحذف أبدًا: الخروج يغلق السجل (active=false + leftAt) ليبقى تاريخ العضوية كاملًا.
// source: auto (من الحلقة/الدور) أو manual (أضافته الإدارة).
// excluded: أزالته الإدارة يدويًا — المزامنة التلقائية لا تعيده حتى تضيفه الإدارة مرة أخرى.
const memberSchema = new mongoose.Schema({
  conversation: { type: mongoose.Schema.Types.ObjectId, ref: "Conversation", required: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  role: { type: String, required: true },
  active: { type: Boolean, default: true },
  source: { type: String, enum: ["auto", "manual", "direct"], default: "auto" },
  excluded: { type: Boolean, default: false },
  joinedAt: { type: Date, default: Date.now },
  leftAt: { type: Date, default: null },
  leftReason: { type: String, trim: true, maxlength: 40, default: null },
  addedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  removedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  // آخر قراءة: كل رسالة بعده (من غير المستخدم) غير مقروءة
  lastReadAt: { type: Date, default: () => new Date() },
  // آخر وصول لجهاز العضو (✓✓). فارغ في العضويات القديمة: القراءة تكفي دليلًا على الوصول
  lastDeliveredAt: { type: Date, default: null },
  mutedUntil: { type: Date, default: null },
  muteForever: { type: Boolean, default: false },
}, { timestamps: true });

// عضوية نشطة واحدة فقط لكل مستخدم في كل محادثة
memberSchema.index({ conversation: 1, user: 1 }, { unique: true, partialFilterExpression: { active: true } });
memberSchema.index({ user: 1, active: 1 });
memberSchema.index({ conversation: 1, active: 1 });

module.exports = mongoose.model("ConversationMember", memberSchema);
