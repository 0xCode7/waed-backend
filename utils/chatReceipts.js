// علامات الرسائل: ✓ أُرسلت، ✓✓ وصلت، ✓✓ زرقاء قُرئت. وفي الغرف تكتمل العلامة عند كل الأعضاء.
const Conversation = require("../models/conversationModel");
const Member = require("../models/conversationMemberModel");
const Message = require("../models/messageModel");
const events = require("./chatEvents");

const ms = (date) => (date ? new Date(date).getTime() : 0);
const deliveredMs = (member) => Math.max(ms(member.lastDeliveredAt), ms(member.lastReadAt));

// الأعضاء الآخرون أصحاب الحسابات الفعالة
async function others(conversationId, userId) {
  const list = await Member.find({ conversation: conversationId, active: true, user: { $ne: userId } }).populate("user", "name role active").lean();
  return list.filter((m) => m.user?.active);
}

// كل رسالة قبل readAt قرأها الجميع، وقبل deliveredAt وصلت للجميع
async function summary(conversationId, userId) {
  const list = await others(conversationId, userId);
  if (!list.length) return { readAt: null, deliveredAt: null };
  const least = (of) => { const value = Math.min(...list.map(of)); return value ? new Date(value) : null; };
  return { readAt: least((m) => ms(m.lastReadAt)), deliveredAt: least(deliveredMs) };
}

// من قرأ رسالة، ومن وصلته، ومن لم تصله بعد. من انضم بعدها لا يُحسب
async function forMessage(message) {
  const at = ms(message.createdAt);
  const result = { read: [], delivered: [], pending: [] };
  for (const m of await others(message.conversation, message.sender)) {
    if (ms(m.joinedAt) > at) continue;
    result[ms(m.lastReadAt) >= at ? "read" : deliveredMs(m) >= at ? "delivered" : "pending"].push({ id: m.user._id, name: m.user.name, role: m.user.role });
  }
  return result;
}

// جهاز العضو استلم ما أُرسل حتى الآن. يُبلَّغ أصحاب الرسائل الجديدة فقط
async function deliver(userId, conversationIds = null, now = new Date()) {
  const filter = { user: userId, active: true, ...(conversationIds ? { conversation: { $in: conversationIds } } : {}) };
  const members = await Member.find(filter).select("conversation lastDeliveredAt lastReadAt").lean();
  const active = await Conversation.find({ _id: { $in: members.map((m) => m.conversation) }, lastMessageAt: { $ne: null } }).select("lastMessageAt").lean();
  const last = new Map(active.map((c) => [String(c._id), ms(c.lastMessageAt)]));
  const fresh = members.filter((m) => (last.get(String(m.conversation)) || 0) > deliveredMs(m));
  if (!fresh.length) return;
  await Member.updateMany({ _id: { $in: fresh.map((m) => m._id) } }, { $max: { lastDeliveredAt: now } });
  await Promise.all(fresh.map(async (m) => {
    const senders = await Message.distinct("sender", { conversation: m.conversation, sender: { $ne: userId }, createdAt: { $gt: new Date(deliveredMs(m)), $lte: now } });
    events.publish(senders, "delivered", { conversationId: m.conversation, at: now });
  }));
}

module.exports = { summary, forMessage, deliver };
