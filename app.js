const express = require("express");
const cors = require("cors");
const authRoutes = require("./routes/authRoutes");
const userRoutes = require("./routes/userRoutes");
const studentRoutes = require("./routes/studentRoutes");
const halaqaRoutes = require("./routes/halaqaRoutes");
const reportRoutes = require("./routes/reportRoutes");
const parentRoutes = require("./routes/parentRoutes");
const adminRoutes = require("./routes/adminRoutes");
const sessionRoutes = require("./routes/sessionRoutes");
const homeworkRoutes = require("./routes/homeworkRoutes");
const hemmaRoutes = require("./routes/hemmaRoutes");
const teacherRoutes = require("./routes/teacherRoutes");
const analyticsRoutes = require("./routes/analyticsRoutes");
const requestRoutes = require("./routes/requestRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const studentPortalRoutes = require("./routes/studentPortalRoutes");
const programRoutes = require("./routes/programRoutes");
const chatRoutes = require("./routes/chatRoutes");
const exportRoutes = require("./routes/exportRoutes");
const pushRoutes = require("./routes/pushRoutes");
const siteRoutes = require("./routes/siteRoutes");
const quranRoutes = require("./routes/quranRoutes");
const financeRoutes = require("./routes/financeRoutes");
const awardRoutes = require("./routes/awardRoutes");
const initiativeRoutes = require("./routes/initiativeRoutes");
const educationalExpansionRoutes = require("./routes/educationalExpansionRoutes");
const periodReportRoutes = require("./routes/periodReportRoutes");
const achievementRoutes = require("./routes/achievementRoutes");
const liveRoutes = require("./routes/liveRoutes");
const ops = require("./controllers/opsController");
const authController = require("./controllers/authController");
const { notFound, globalError } = require("./middlewares/errorMiddleware");
const { securityHeaders } = require("./middlewares/securityHeaders");
const { rejectOperatorKeys } = require("./utils/validation");

const app = express();
app.disable("x-powered-by");
// الـAPI خلف nginx على نفس السيرفر: نثق في X-Forwarded-For من loopback فقط علشان req.ip يبقى عنوان المستخدم.
// لازم nginx يضبط X-Forwarded-For (موثق في PHASE_00_HANDOVER.md). القيمة قابلة للتغيير من TRUST_PROXY.
const trustProxy = process.env.TRUST_PROXY || "loopback";
app.set("trust proxy", /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
app.use(securityHeaders);
// FRONTEND_URL ممكن يكون أكتر من رابط مفصولين بفاصلة
const allowedOrigins = new Set([
  "https://waed.site",
  "https://www.waed.site",
  // أصل تطبيق الآيفون: التحديث الفوري للمحادثات يتصل من الشاشة مباشرة (الدخول بالتوكن لا بالكوكيز)
  "capacitor://waed.site",
  "http://localhost:5173",
  ...String(process.env.FRONTEND_URL || "").split(",").map((url) => url.trim().replace(/\/$/, "")),
].filter(Boolean));
app.use(cors({
  // الأصل غير المسموح بيترفض من غير هيدرز CORS بدل ما يرجّع 500
  origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)),
}));
// webhook خادم الوسائط يحتاج الجسم الخام للتحقق من التوقيع ← قبل express.json
app.post("/api/live/webhook", express.raw({ type: ["application/webhook+json", "application/json"], limit: "64kb" }), require("./controllers/liveController").webhook);
app.use(express.json({ limit: "100kb" }));
app.use(rejectOperatorKeys);

// minClient: أقل إصدار واجهة متوافق مع هذا الـAPI (الواجهة الأقدم تطلب من المستخدم التحديث)
app.get("/api/health", (req, res) => res.json({ success: true, message: "Waed API is running", minClient: 6 }));
app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/students", studentRoutes);
app.use("/api/halaqas", halaqaRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/parent", parentRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/sessions", sessionRoutes);
app.use("/api/homework", homeworkRoutes);
app.use("/api/hemma", hemmaRoutes);
app.use("/api/teacher", teacherRoutes);
app.use("/api/analytics", analyticsRoutes);
app.use("/api/requests", requestRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/student", studentPortalRoutes);
app.use("/api/programs", programRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/exports", exportRoutes);
app.use("/api/push", pushRoutes);
app.use("/api/site", siteRoutes);
app.use("/api/quran", quranRoutes);
app.use("/api/finance", financeRoutes);
app.use("/api/awards", awardRoutes);
app.use("/api/initiatives", initiativeRoutes);
app.use("/api/education-v2", educationalExpansionRoutes);
app.use("/api/period-reports", periodReportRoutes);
app.use("/api/achievements", achievementRoutes);
app.use("/api/live", liveRoutes);
// إعدادات وحالة المهام التشغيلية (الإدارة)
app.get("/api/admin/ops/reminders", authController.protect, authController.allowTo("admin"), ops.getReminders);
app.put("/api/admin/ops/reminders", authController.protect, authController.allowTo("admin"), ops.updateReminders);
app.get("/api/admin/ops/auto-reminders", authController.protect, authController.allowTo("admin"), ops.getAutoReminders);
app.put("/api/admin/ops/auto-reminders/:kind", authController.protect, authController.allowTo("admin"), ops.updateAutoReminders);
app.get("/api/admin/ops/jobs", authController.protect, authController.allowTo("admin"), ops.getJobs);
app.use(notFound);
app.use(globalError);

module.exports = app;
