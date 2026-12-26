// Web Push (VAPID). مفعّل فقط عند ضبط VAPID_PUBLIC_KEY و VAPID_PRIVATE_KEY و VAPID_SUBJECT.
// المحتوى عام دائمًا (لا نص رسائل أو أسماء أطفال على شاشة القفل)، والتفاصيل داخل المنصة بعد الفتح.
const webpush = require("web-push");
const mongoose = require("mongoose");
const PushSubscription = require("../models/pushSubscriptionModel");
const Notification = require("../models/notificationModel");
const preferences = require("./notificationPreferences");

// عنوان كل نوع ووصف افتراضي آمن لشاشة القفل (بدون أسماء طلاب أو محتوى)
const CATEGORY = {
  message: ["الرسائل", "أرسل لك رسالة جديدة."],
  homework_due: ["الواجبات", "تذكير: موعد تسليم واجب قريب."],
  homework: ["الواجبات", "تمت إضافة واجب جديد."],
  followup: ["المتابعة", "تم تسجيل متابعة جديدة من الحلقة."],
  absence: ["المتابعة", "تم تسجيل الحضور في الحلقة."],
  request_new: ["طلبات التواصل", "وصل طلب جديد."],
  request_reply: ["طلبات التواصل", "يوجد رد جديد على طلبك."],
  request_parent_reply: ["طلبات التواصل", "رد ولي الأمر على الطلب."],
  request_status: ["طلبات التواصل", "تغيّرت حالة طلبك."],
  announcement: ["إعلانات المركز", "إعلان جديد من المركز."],
  account: ["حسابك", "تحديث في حسابك."],
  program: ["البرامج", "تحديث في البرامج."],
  live: ["البث المباشر", "تحديث في الاجتماعات المباشرة."],
};
const ROOM_WORD = { halaqa: "غرفة", admin_teachers: "غرفة", admin_supervisors: "غرفة", custom: "مجموعة" };

// الوجهة: مسار داخلي فقط بصيغة آمنة (المعرفات من الخادم). أي شيء آخر ← صفحة الإشعارات
const SAFE_LINK = /^\/dashboard(\/[A-Za-z0-9_-]+)*(\?[A-Za-z0-9_=&-]{0,80})?$/;
const safeLink = (link) => (typeof link === "string" && SAFE_LINK.test(link) ? link : "/dashboard/notifications");
const clip = (text, max) => (text && text.length > max ? `${text.slice(0, max - 1)}…` : text || "");

let configuredKey = null;
function configured() {
  const { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv, VAPID_SUBJECT: subject } = process.env;
  if (!pub || !priv || !subject) return false;
  if (configuredKey !== pub) {
    webpush.setVapidDetails(subject, pub, priv);
    configuredKey = pub;
  }
  return true;
}

const publicKey = () => (configured() ? process.env.VAPID_PUBLIC_KEY : null);

// نص الإشعار: "واعد — <النوع>" + اسم المرسل والغرفة للرسائل. المحتوى فقط عند تفعيل المعاينة على الجهاز.
function payloadFor(entry, { preview = false, badge } = {}) {
  const [category, generic] = CATEGORY[entry.type] || ["إشعار", "لديك إشعار جديد."];
  const meta = entry.push || {};
  let body;
  if (entry.type === "message" && meta.sender) {
    const where = meta.place ? ` في ${ROOM_WORD[meta.room] || "غرفة"} ${meta.place}` : "";
    const action = meta.action || (meta.place ? `أرسل رسالة جديدة${where}.` : "أرسل لك رسالة خاصة.");
    body = preview && meta.preview ? `${meta.sender}${meta.place ? ` · ${meta.place}` : ""}\n${clip(meta.preview, 120)}` : `${meta.sender}\n${action}`;
  } else if (entry.type === "live" && !preview) {
    body = clip(entry.title, 120) || generic; // عناوين إشعارات البث عبارات ثابتة بلا أسماء
  } else {
    body = preview ? clip([entry.title, entry.body].filter(Boolean).join("\n"), 180) : generic;
  }
  return JSON.stringify({
    title: `واعد — ${category}${entry.type === "message" && meta.unread > 1 ? ` (${meta.unread})` : ""}`,
    body,
    url: safeLink(entry.link),
    // نفس المحادثة/النوع يستبدل الإشعار السابق بدل تكديسه
    tag: meta.tag ? `waed-${meta.tag}` : `waed-${String(entry.key || entry.type).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 60)}`,
    ...(meta.eventId ? { eventId: String(meta.eventId), unread: Math.max(1, Number(meta.unread) || 1) } : {}),
    ...(Number.isInteger(badge) ? { badgeCount: Math.max(0, badge) } : {}),
  });
}

// إرسال لإشعارات جديدة فعلًا (بعد منع التكرار في notify). لا يرمي أخطاء.
async function sendForEntries(entries) {
  if (!configured() || !entries.length) return { sent: 0, removed: 0 };
  const byUser = new Map();
  entries.forEach((entry) => byUser.set(String(entry.user), entry)); // إشعار push واحد لكل مستخدم في الدفعة
  const userIds = [...byUser.keys()];
  const [subs, preferenceMap, badgeRows] = await Promise.all([
    PushSubscription.find({ user: { $in: userIds } }).lean(),
    preferences.forUsers(userIds),
    Notification.aggregate([{ $match: { user: { $in: userIds.map((id) => new mongoose.Types.ObjectId(id)) }, readAt: null } }, { $group: { _id: "$user", count: { $sum: 1 } } }]),
  ]);
  const badges = new Map(badgeRows.map((row) => [String(row._id), row.count]));
  let sent = 0;
  let removed = 0;
  await Promise.all(subs.map(async (sub) => {
    try {
      const entry = byUser.get(String(sub.user));
      if (!preferences.allows(preferenceMap.get(String(sub.user)), entry)) return;
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: sub.keys },
        payloadFor(entry, { preview: sub.preview, badge: badges.get(String(sub.user)) || 0 }),
        { TTL: 24 * 3600, urgency: entry.type === "message" ? "high" : "normal", timeout: 10000 },
      );
      sent += 1;
      await PushSubscription.updateOne({ _id: sub._id }, { lastSuccessAt: new Date(), failures: 0 });
    } catch (error) {
      if (error.statusCode === 404 || error.statusCode === 410) {
        await PushSubscription.deleteOne({ _id: sub._id });
        removed += 1;
      } else {
        const failures = (sub.failures || 0) + 1;
        if (failures >= 10) { await PushSubscription.deleteOne({ _id: sub._id }); removed += 1; }
        else await PushSubscription.updateOne({ _id: sub._id }, { failures });
      }
    }
  }));
  return { sent, removed };
}

module.exports = { configured, publicKey, sendForEntries, payloadFor, safeLink, CATEGORY };
