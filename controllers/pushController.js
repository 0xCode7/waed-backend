// اشتراكات إشعارات الجهاز (Web Push) لكل مستخدم. الإذن يُطلب من المستخدم داخل المنصة بزر صريح.
const PushSubscription = require("../models/pushSubscriptionModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const push = require("../utils/webPush");
const devices = require("../utils/deviceInbox");

exports.config = catchAsync(async (req, res) => {
  // device: إعدادات هذا الجهاز (عند تمرير endpoint يخص المستخدم نفسه)
  const endpoint = typeof req.query.endpoint === "string" ? req.query.endpoint : "";
  const device = endpoint ? await PushSubscription.findOne({ endpoint, user: req.user._id }).select("preview").lean() : null;
  res.json({
    success: true,
    data: {
      enabled: push.configured(), publicKey: push.publicKey(),
      subscriptions: await PushSubscription.countDocuments({ user: req.user._id }),
      device: device ? { preview: device.preview } : null,
    },
  });
});

// POST /push/preferences { endpoint, preview } — معاينة محتوى الرسائل لهذا الجهاز فقط
exports.preferences = catchAsync(async (req, res) => {
  const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint : "";
  if (typeof req.body?.preview !== "boolean") throw new AppError("قيمة الإعداد غير صحيحة", 400);
  const updated = await PushSubscription.findOneAndUpdate({ endpoint, user: req.user._id }, { preview: req.body.preview }, { returnDocument: "after" });
  if (!updated) throw new AppError("فعّل إشعارات هذا الجهاز أولًا", 404);
  res.json({ success: true, data: { preview: updated.preview } });
});

function parseSubscription(body) {
  const sub = body?.subscription;
  const endpoint = typeof sub?.endpoint === "string" ? sub.endpoint : "";
  if (!/^https:\/\/[^\s]{10,990}$/.test(endpoint)) throw new AppError("اشتراك الإشعارات غير صالح", 400);
  const p256dh = sub?.keys?.p256dh;
  const auth = sub?.keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string" || p256dh.length > 200 || auth.length > 100 || !p256dh || !auth) {
    throw new AppError("اشتراك الإشعارات غير صالح", 400);
  }
  return { endpoint, keys: { p256dh, auth } };
}

exports.subscribe = catchAsync(async (req, res) => {
  if (!push.configured()) throw new AppError("إشعارات الجهاز غير مفعلة على الخادم حاليًا", 503);
  const { endpoint, keys } = parseSubscription(req.body);
  // نفس الجهاز مع حساب آخر: الاشتراك ينتقل للحساب الحالي فقط (لا تصل إشعارات الحساب السابق)
  await PushSubscription.findOneAndUpdate(
    { endpoint },
    { user: req.user._id, keys, userAgent: String(req.get("user-agent") || "").slice(0, 200), failures: 0 },
    { upsert: true },
  );
  res.status(201).json({ success: true });
});

exports.unsubscribe = catchAsync(async (req, res) => {
  const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint : "";
  if (endpoint) await PushSubscription.deleteOne({ endpoint, user: req.user._id });
  else await PushSubscription.deleteMany({ user: req.user._id });
  res.json({ success: true });
});

// ===== تطبيق الهاتف =====
const deviceToken = (req) => {
  const token = req.get("x-device-token");
  if (typeof token !== "string" || !/^[\w-]{43}$/.test(token)) throw new AppError("رمز الجهاز غير صالح", 401);
  return token;
};

exports.registerDevice = catchAsync(async (req, res) => {
  res.status(201).json({ success: true, data: { token: await devices.register(req.user, { preview: req.body?.preview === true }) } });
});

// PUT /push/device/push-token { token } — عنوان الهاتف في Firebase
exports.linkDevice = catchAsync(async (req, res) => {
  const token = req.body?.token;
  if (typeof token !== "string" || !/^[\w:-]{20,1000}$/.test(token)) throw new AppError("عنوان الجهاز غير صالح", 400);
  if (!(await devices.link(deviceToken(req), token))) throw new AppError("رمز الجهاز غير صالح", 401);
  res.json({ success: true });
});

exports.removeDevice = catchAsync(async (req, res) => {
  await devices.revoke(deviceToken(req));
  res.json({ success: true });
});

// GET /push/device/inbox?since=<ms> — now يُرسل كما هو في الطلب التالي
exports.deviceInbox = catchAsync(async (req, res) => {
  const now = new Date();
  const items = await devices.inbox(deviceToken(req), req.query.since, now);
  if (!items) throw new AppError("رمز الجهاز غير صالح", 401);
  res.set("Cache-Control", "no-store").json({ success: true, now: now.getTime(), data: items });
});
