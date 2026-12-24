const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

// صلاحيات محددة إضافية لحسابات الطاقم (المعلم/المشرف) دون منحهم صلاحيات الإدارة الكاملة.
// الإدارة تملك كل الصلاحيات ضمنيًا.
// Phase 07: analytics (التحليلات على مستوى المركز) و automation (إدارة قواعد الأتمتة) — معطلة افتراضيًا ولا تُمنح تلقائيًا
const PERMISSIONS = ["finance", "student_affairs", "site_content", "analytics", "automation"];

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, minlength: 3 },
  role: {
    type: String,
    enum: ["admin", "supervisor", "teacher", "parent", "student"],
    required: true,
  },
  gender: { type: String, enum: ["male", "female"] },
  phone: { type: String, required: true, unique: true, trim: true },
  password: { type: String, required: true, minlength: 8, select: false },
  active: { type: Boolean, default: true },
  mustChangePassword: { type: Boolean, default: false },
  // وقت إصدار كلمة مرور مؤقتة (إنشاء حساب أو إعادة تعيين). وجوده مع mustChangePassword
  // يجعل تغيير كلمة المرور إلزاميًا. الحسابات القديمة بدون هذا الحقل لا تتأثر.
  tempPasswordIssuedAt: { type: Date, default: null },
  // رقم نسخة الجلسات: زيادته تُبطل كل access/refresh tokens السابقة
  tokenVersion: { type: Number, default: 0 },
  refreshToken: { type: String, select: false },
  // ترتيب القائمة الجانبية الذي اختاره المستخدم (فارغ = الترتيب الأساسي)
  navOrder: { type: [String], default: undefined },
  permissions: { type: [{ type: String, enum: PERMISSIONS }], default: undefined },
}, { timestamps: true });

userSchema.pre("save", async function () {
  if (!this.isModified("password")) return;
  this.password = await bcrypt.hash(this.password, 12);
});

userSchema.methods.comparePassword = function (password) {
  return bcrypt.compare(password, this.password);
};

// تغيير كلمة المرور إلزامي فقط للحسابات التي أصدر لها النظام كلمة مؤقتة بعد Phase 00
userSchema.virtual("passwordChangeRequired").get(function () {
  return Boolean(this.mustChangePassword && this.tempPasswordIssuedAt);
});

// إصدار كلمة مرور مؤقتة وإبطال الجلسات السابقة
userSchema.methods.issueTemporaryPassword = function (password) {
  this.password = password;
  this.mustChangePassword = true;
  this.tempPasswordIssuedAt = new Date();
  this.tokenVersion = (this.tokenVersion || 0) + 1;
  this.refreshToken = undefined;
};

module.exports = mongoose.model("User", userSchema);
module.exports.PERMISSIONS = PERMISSIONS;
