// إعدادات وحالة المهام التشغيلية (الإدارة فقط): تذكيرات الواجبات، المهام المجدولة، فحص المرفقات.
const Setting = require("../models/settingModel");
const JobRun = require("../models/jobRunModel");
const Attachment = require("../models/attachmentModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const audit = require("../utils/audit");
const reminders = require("../utils/reminders");
const autoReminders = require("../utils/autoReminders");
const virusScan = require("../utils/virusScan");
const push = require("../utils/webPush");

exports.getReminders = catchAsync(async (req, res) => {
  const [settings, runs] = await Promise.all([
    reminders.getSettings(),
    JobRun.find({ name: "homework-reminders" }).sort({ startedAt: -1 }).limit(10).lean(),
  ]);
  res.json({ success: true, data: { settings, timezone: process.env.CENTER_TIMEZONE || "Africa/Cairo", runs } });
});

exports.updateReminders = catchAsync(async (req, res) => {
  let value;
  try { value = reminders.parseSettings(req.body || {}); } catch (error) { throw new AppError(error.message, 400); }
  const before = await reminders.getSettings();
  const after = { ...before, ...value };
  await Setting.findOneAndUpdate({ key: "homework_reminders" }, { value: after, updatedBy: req.user._id }, { upsert: true });
  await audit.record(req.user, {
    action: "settings.reminders",
    entity: { type: "setting", label: "تذكيرات الواجبات" },
    summary: `تعديل إعدادات تذكيرات الواجبات (${after.enabled ? `مفعلة الساعة ${after.hour}` : "متوقفة"})`,
    changes: audit.diff(before, after, ["enabled", "hour", "today", "tomorrow"]),
  });
  res.json({ success: true, data: after });
});

// التذكيرات التلقائية الجديدة: تذكير المعلم بتسجيل الجلسة، وتذكير الاشتراك المتأخر لولي الأمر
exports.getAutoReminders = catchAsync(async (req, res) => {
  const kinds = Object.keys(autoReminders.KINDS);
  const [settings, runs] = await Promise.all([
    Promise.all(kinds.map((kind) => autoReminders.getSettings(kind))),
    JobRun.find({ name: { $in: ["session-reminders", "fee-reminders"] } }).sort({ startedAt: -1 }).limit(10).lean(),
  ]);
  res.json({ success: true, data: { ...Object.fromEntries(kinds.map((kind, i) => [kind, settings[i]])), runs } });
});

exports.updateAutoReminders = catchAsync(async (req, res) => {
  const def = autoReminders.KINDS[req.params.kind];
  if (!def) throw new AppError("نوع التذكير غير معروف", 404);
  let value;
  try { value = autoReminders.parseSettings(req.params.kind, req.body || {}); } catch (error) { throw new AppError(error.message, 400); }
  const before = await autoReminders.getSettings(req.params.kind);
  const after = { ...before, ...value };
  await Setting.findOneAndUpdate({ key: def.key }, { value: after, updatedBy: req.user._id }, { upsert: true });
  await audit.record(req.user, {
    action: "settings.reminders",
    entity: { type: "setting", label: def.label },
    summary: `تعديل ${def.label} (${after.enabled ? "مفعّل" : "متوقف"})`,
    changes: audit.diff(before, after, Object.keys(def.defaults)),
  });
  res.json({ success: true, data: after });
});

exports.getJobs = catchAsync(async (req, res) => {
  const [runs, scanCounts] = await Promise.all([
    JobRun.find({}).sort({ startedAt: -1 }).limit(30).lean(),
    Attachment.aggregate([{ $group: { _id: { $ifNull: ["$scanStatus", "pending"] }, count: { $sum: 1 } } }]),
  ]);
  res.json({
    success: true,
    data: {
      scheduler: process.env.SCHEDULER_DISABLED === "1" ? "disabled" : "enabled",
      scanner: virusScan.describe(),
      scan: Object.fromEntries(scanCounts.map((c) => [c._id, c.count])),
      cleanup: { apply: process.env.UPLOAD_CLEANUP_APPLY === "true" },
      push: { configured: push.configured() },
      runs,
    },
  });
});
