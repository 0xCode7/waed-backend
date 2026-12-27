// إشعارات تطبيق الهاتف: التطبيق يسأل عن الجديد كل فترة في الخلفية، برمز خاص لا يفتح أي شيء آخر.
const crypto = require("crypto");
const DeviceToken = require("../models/deviceTokenModel");
const Notification = require("../models/notificationModel");
const Conversation = require("../models/conversationModel");
const Member = require("../models/conversationMemberModel");
const User = require("../models/userModel");
const preferences = require("./notificationPreferences");
const { CATEGORY, safeLink } = require("./webPush");
const receipts = require("./chatReceipts");
const { messageCategory, memberMuted } = require("./chatCategory");

const MAX_DEVICES = 5;
const MAX_ITEMS = 10;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const hash = (token) => crypto.createHash("sha256").update(token).digest("hex");
const conversationOf = (item) => (item.type === "message" ? /^message:([0-9a-f]{24}):/.exec(item.key)?.[1] : null);

async function register(user, { preview = false } = {}) {
  const token = crypto.randomBytes(32).toString("base64url");
  await DeviceToken.create({ user: user._id, tokenHash: hash(token), tokenVersion: user.tokenVersion || 0, preview });
  const old = await DeviceToken.find({ user: user._id }).sort({ lastSeenAt: -1, _id: -1 }).skip(MAX_DEVICES).select("_id").lean();
  if (old.length) await DeviceToken.deleteMany({ _id: { $in: old.map((d) => d._id) } });
  return token;
}

// عنوان Firebase لهاتف واحد يخص رمزًا واحدًا: تبديل الحساب ينقله
async function link(token, pushToken) {
  const device = await DeviceToken.findOneAndUpdate({ tokenHash: hash(token) }, { pushToken }).select("_id").lean();
  if (device) await DeviceToken.updateMany({ pushToken, _id: { $ne: device._id } }, { $unset: { pushToken: 1 } });
  return Boolean(device);
}

const revoke = (token) => DeviceToken.deleteOne({ tokenHash: hash(token) });

// يرجع null لو الرمز لم يعد صالحًا (خروج، تغيير كلمة المرور، إيقاف الحساب)
async function inbox(token, since, now = new Date()) {
  const device = await DeviceToken.findOneAndUpdate({ tokenHash: hash(token) }, { lastSeenAt: now }).lean();
  if (!device) return null;
  const user = await User.findById(device.user).select("active tokenVersion").lean();
  if (!user?.active || (user.tokenVersion || 0) !== device.tokenVersion) {
    await DeviceToken.deleteOne({ _id: device._id });
    return null;
  }
  const from = new Date(Math.min(now.getTime(), Math.max(Number(since) || 0, now.getTime() - MAX_AGE_MS)));
  const items = await Notification.find({ user: device.user, readAt: null, createdAt: { $gt: from, $lte: now } }).sort({ createdAt: -1 }).limit(MAX_ITEMS * 3).lean();
  if (!items.length) return [];
  const ids = [...new Set(items.map(conversationOf).filter(Boolean))];
  const [prefs, conversations, members] = await Promise.all([
    preferences.forUsers([device.user]),
    Conversation.find({ _id: { $in: ids } }).select("type program").lean(),
    Member.find({ conversation: { $in: ids }, user: device.user, active: true }).lean(),
  ]);
  const conversation = new Map(conversations.map((c) => [String(c._id), c]));
  const member = new Map(members.map((m) => [String(m.conversation), m]));
  const tags = new Set();
  const result = items.filter((item) => {
    const id = conversationOf(item);
    if (id && (!member.has(id) || memberMuted(member.get(id)))) return false;
    return preferences.allows(prefs.get(String(device.user)), { type: item.type, push: id ? { category: messageCategory(conversation.get(id)) } : null }, now);
  }).map((item) => {
    const [category, generic] = CATEGORY[item.type] || ["إشعار", "لديك إشعار جديد."];
    const id = conversationOf(item);
    // من غير المعاينة: اسم المرسل فقط للرسائل، وعبارة عامة لغيرها (لا أسماء طلاب على شاشة القفل)
    const text = device.preview ? [item.title, item.body].filter(Boolean).join("\n") : item.type === "message" ? item.title : generic;
    return { id: String(item._id), tag: id ? `msg-${id}` : String(item._id), title: `واعد — ${category}`, body: text, link: safeLink(item.link), at: item.createdAt.getTime() };
  // أحدث إشعار لكل محادثة يكفي
  }).filter((item) => !tags.has(item.tag) && tags.add(item.tag)).slice(0, MAX_ITEMS);
  const reached = result.filter((x) => x.tag.startsWith("msg-")).map((x) => x.tag.slice(4));
  if (reached.length) await receipts.deliver(device.user, reached, now);
  return result;
}

module.exports = { register, link, revoke, inbox };
