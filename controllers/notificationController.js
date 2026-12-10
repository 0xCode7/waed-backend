// إشعارات المستخدم الحالي فقط (كل استعلام مقيد بـ user: req.user._id).
const mongoose = require("mongoose");
const Notification = require("../models/notificationModel");
const Student = require("../models/studentModel");
const Homework = require("../models/homeworkModel");
const HalaqaReport = require("../models/halaqaReportModel");
const Halaqa = require("../models/halaqaModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { assertObjectId } = require("../utils/validation");
const { entriesFor } = require("../utils/reminders");
const { notify, homeworkText } = require("../utils/notify");
const { today, addDays } = require("../utils/dates");
const audit = require("../utils/audit");
const NotificationPreference = require("../models/notificationPreferenceModel");
const preference = require("../utils/notificationPreferences");

const view = (item) => ({
  id: item._id, type: item.type, title: item.title, body: item.body || null, link: item.link || null,
  read: Boolean(item.readAt), createdAt: item.createdAt,
});

// تذكير بموعد الواجب (اليوم/غدًا) — يُنشأ عند فتح الإشعارات بدل نظام جدولة.
// مفتاح ثابت لكل واجب يمنع التكرار، ومرة كل 10 دقائق كحد أقصى لكل مستخدم.
const lastCheck = new Map();
async function ensureDueReminders(user) {
  if (!["parent", "student"].includes(user.role)) return;
  const key = String(user._id);
  if (Date.now() - (lastCheck.get(key) || 0) < 10 * 60 * 1000) return;
  lastCheck.set(key, Date.now());
  if (lastCheck.size > 5000) lastCheck.clear();
  const students = await Student.find(user.role === "parent" ? { parent: user._id, active: true } : { userAccount: user._id, active: true })
    .select("fullName parent userAccount").lean();
  const todayDay = today();
  // نفس منطق التذكير المجدول (utils/reminders) — فقط إشعارات هذا المستخدم
  const entries = await entriesFor(students, [todayDay, addDays(todayDay, 1)]);
  await notify(entries.filter((entry) => String(entry.user) === key));
}

// GET /api/notifications?page&limit&unread=true
exports.listNotifications = catchAsync(async (req, res) => {
  await ensureDueReminders(req.user);
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 20, 1), 50);
  const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
  const filter = { user: req.user._id, ...(req.query.unread === "true" ? { readAt: null } : {}) };
  const [total, unread, items] = await Promise.all([
    Notification.countDocuments(filter),
    Notification.countDocuments({ user: req.user._id, readAt: null }),
    Notification.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
  ]);
  res.json({ success: true, total, unread, page, pages: Math.max(Math.ceil(total / limit), 1), data: items.map(view) });
});

// GET /api/notifications/unread-count
exports.unreadCount = catchAsync(async (req, res) => {
  await ensureDueReminders(req.user);
  res.json({ success: true, data: { unread: await Notification.countDocuments({ user: req.user._id, readAt: null }) } });
});

exports.badgeCount = catchAsync(async (req, res) => {
  res.json({ success: true, data: { unread: await Notification.countDocuments({ user: req.user._id, readAt: null }) } });
});

exports.getPreferences = catchAsync(async (req, res) => {
  const current = await NotificationPreference.findOne({ user: req.user._id }).lean();
  res.json({ success: true, data: preference.view(current) });
});

exports.updatePreferences = catchAsync(async (req, res) => {
  const body = req.body || {};
  const update = {};
  for (const key of preference.KEYS) {
    if (body[key] !== undefined) {
      if (typeof body[key] !== "boolean") throw new AppError("قيمة إعداد الإشعارات غير صحيحة", 400);
      update[key] = body[key];
    }
  }
  if (body.quietHours !== undefined) {
    const quiet = body.quietHours;
    if (!quiet || typeof quiet.enabled !== "boolean" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(quiet.start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(quiet.end)) throw new AppError("ساعات الهدوء غير صحيحة", 400);
    update.quietHours = quiet;
  }
  const saved = await NotificationPreference.findOneAndUpdate({ user: req.user._id }, { $set: update, $setOnInsert: { user: req.user._id } }, { upsert: true, returnDocument: "after", runValidators: true }).lean();
  res.json({ success: true, data: preference.view(saved) });
});

// PATCH /api/notifications/:id/read
exports.markRead = catchAsync(async (req, res) => {
  const item = await Notification.findOneAndUpdate(
    { _id: assertObjectId(req.params.id, "الإشعار غير موجود"), user: req.user._id },
    { $set: { readAt: new Date() } },
    { new: true },
  ).lean();
  if (!item) throw new AppError("الإشعار غير موجود", 404);
  res.json({ success: true, data: view(item) });
});

// POST /api/notifications/read-all
exports.markAllRead = catchAsync(async (req, res) => {
  const result = await Notification.updateMany({ user: req.user._id, readAt: null }, { $set: { readAt: new Date() } });
  res.json({ success: true, data: { updated: result.modifiedCount } });
});

// POST /api/notifications/announce (الإدارة) { title, body, halaqa? } — رسالة مهمة لأولياء الأمور
exports.announce = catchAsync(async (req, res) => {
  const body = req.body || {};
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const text = typeof body.body === "string" ? body.body.trim() : "";
  if (!title || title.length > 120) throw new AppError("اكتب عنوانًا للرسالة (حتى 120 حرفًا)", 400);
  if (!text || text.length > 400) throw new AppError("اكتب نص الرسالة (حتى 400 حرف)", 400);
  const studentFilter = { active: true };
  let halaqa = null;
  if (body.halaqa) {
    halaqa = await Halaqa.findById(assertObjectId(body.halaqa, "الحلقة غير صحيحة")).select("name").lean();
    if (!halaqa) throw new AppError("الحلقة غير موجودة", 404);
    studentFilter.halaqa = halaqa._id;
  }
  const parents = await Student.distinct("parent", studentFilter);
  if (!parents.length) throw new AppError("لا يوجد أولياء أمور لطلاب نشطين في هذا الاختيار", 400);
  const id = new mongoose.Types.ObjectId();
  const sent = await notify(parents.map((user) => ({
    user, type: "announcement", key: `announcement:${id}`, title, body: text, link: "/dashboard/notifications",
  })));
  await audit.record(req.user, {
    action: "notification.announce",
    entity: { type: "announcement", id, label: title },
    summary: `رسالة من الإدارة إلى ${sent} ولي أمر${halaqa ? ` (${halaqa.name})` : ""}`,
    meta: { halaqa: halaqa?._id || null, recipients: sent },
  });
  res.status(201).json({ success: true, message: `تم إرسال الرسالة إلى ${sent} ولي أمر`, data: { recipients: sent } });
});

module.exports.helpers = { ensureDueReminders, view };
