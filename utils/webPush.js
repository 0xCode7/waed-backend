// Web Push (VAPID). مفعّل فقط عند ضبط VAPID_PUBLIC_KEY و VAPID_PRIVATE_KEY و VAPID_SUBJECT.
// المحتوى عام دائمًا (لا نص رسائل أو أسماء أطفال على شاشة القفل)، والتفاصيل داخل المنصة بعد الفتح.
const webpush = require("web-push");
const PushSubscription = require("../models/pushSubscriptionModel");

const GENERIC = {
  message: "لديك رسالة جديدة",
  homework_due: "تذكير بموعد واجب",
  homework: "تمت إضافة واجب جديد",
  followup: "تحديث جديد من الحلقة",
  absence: "تحديث جديد من الحلقة",
  request_new: "تحديث في طلبات التواصل",
  request_reply: "يوجد رد على طلبك",
  request_parent_reply: "تحديث في طلبات التواصل",
  request_status: "تحديث في طلبك",
  announcement: "إعلان جديد من المركز",
  account: "تحديث في حسابك",
  program: "تحديث في البرامج",
};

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

function payloadFor(entry) {
  return JSON.stringify({
    title: "واعد",
    body: GENERIC[entry.type] || "لديك إشعار جديد",
    url: entry.link && entry.link.startsWith("/dashboard") ? entry.link : "/dashboard",
    tag: entry.type === "message" ? "waed-message" : `waed-${entry.type}`,
  });
}

// إرسال لإشعارات جديدة فعلًا (بعد منع التكرار في notify). لا يرمي أخطاء.
async function sendForEntries(entries) {
  if (!configured() || !entries.length) return { sent: 0, removed: 0 };
  const byUser = new Map();
  entries.forEach((entry) => byUser.set(String(entry.user), entry)); // إشعار push واحد لكل مستخدم في الدفعة
  const subs = await PushSubscription.find({ user: { $in: [...byUser.keys()] } }).lean();
  let sent = 0;
  let removed = 0;
  await Promise.all(subs.map(async (sub) => {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, payloadFor(byUser.get(String(sub.user))), { TTL: 24 * 3600, urgency: "normal", timeout: 10000 });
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

module.exports = { configured, publicKey, sendForEntries, payloadFor, GENERIC };
