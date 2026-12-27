// المحادثات الخاصة وغرف المجموعات — كل الصلاحيات تُفرض هنا عبر utils/chatAccess.
const mongoose = require("mongoose");
const Conversation = require("../models/conversationModel");
const Member = require("../models/conversationMemberModel");
const Message = require("../models/messageModel");
const Attachment = require("../models/attachmentModel");
const Notification = require("../models/notificationModel");
const User = require("../models/userModel");
const Halaqa = require("../models/halaqaModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const audit = require("../utils/audit");
const { notify } = require("../utils/notify");
const events = require("../utils/chatEvents");
const { messageCategory, memberMuted } = require("../utils/chatCategory");
const { REACTIONS, reactionsView } = require("../utils/reactions");
const storage = require("../utils/chatStorage");
const { sniff, mp4Duration, safeName, LIMITS, BLOCKED_EXT, EXT, MB } = require("../utils/fileType");
const access = require("../utils/chatAccess");
const receipts = require("../utils/chatReceipts");
const scanner = require("../utils/attachmentScan");

const PAGE = 30;
const DELETE_WINDOW_MS = 15 * 60 * 1000;
const sid = (id) => String(id);
const clip = (text, max) => (text && text.length > max ? `${text.slice(0, max - 1)}…` : text || "");
const KIND_PREVIEW = { image: "📷 صورة", video: "🎬 فيديو", audio: "🎵 ملف صوتي", voice: "🎤 رسالة صوتية", pdf: "📄 ملف PDF", document: "📎 مستند" };

// ===== حدود معدل بسيطة في الذاكرة (عملية واحدة) =====
const buckets = new Map();
function limit(key, max, windowMs) {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (buckets.size > 20000) buckets.clear();
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  bucket.count += 1;
  if (bucket.count > max) throw new AppError("أرسلت رسائل كثيرة في وقت قصير. انتظر قليلًا ثم حاول مرة أخرى.", 429);
}

function parseText(value) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new AppError("نص الرسالة غير صحيح", 400);
  // إزالة محارف التحكم (عدا السطر الجديد والمسافة) وتقليص الأسطر الفارغة الطويلة
  const text = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(/\n{4,}/g, "\n\n\n").trim();
  if (text.length > 4000) throw new AppError("الرسالة طويلة جدًا (الحد 4000 حرف)", 400);
  return text;
}

const objectId = (value, message) => {
  if (!mongoose.isValidObjectId(value)) throw new AppError(message, 400);
  return new mongoose.Types.ObjectId(String(value));
};

// ===== التحويل لشكل الرد =====
// المرفق بدون حالة فحص (أقدم من الفحص) يُعامل كـpending حتى يُفحص
const attachmentView = (a) => a && ({ id: a._id, kind: a.kind, mime: a.mime, size: a.size, name: a.name, duration: a.duration, scanStatus: a.purgedAt && a.scanStatus !== "infected" ? "unavailable" : a.scanStatus || "pending" });

function messageView(m) {
  const deleted = Boolean(m.deletedAt);
  const reply = m.replyTo && typeof m.replyTo === "object" && m.replyTo._id ? m.replyTo : null;
  return {
    id: m._id,
    conversation: m.conversation,
    sender: { id: m.sender?._id || m.sender, name: m.senderName, role: m.senderRole },
    kind: deleted ? "text" : m.kind,
    text: deleted ? null : m.text || "",
    payload: deleted || !m.payload ? null : m.payload,
    attachment: deleted ? null : attachmentView(m.attachment && m.attachment._id ? m.attachment : null),
    replyTo: reply ? {
      id: reply._id,
      senderName: reply.senderName,
      text: reply.deletedAt ? null : clip(reply.text, 120),
      kind: reply.deletedAt ? "text" : reply.kind,
      attachmentKind: reply.deletedAt ? null : reply.attachment?.kind || null,
      deleted: Boolean(reply.deletedAt),
    } : null,
    deleted,
    reactions: deleted ? [] : reactionsView(m.reactions),
    clientKey: m.clientKey,
    createdAt: m.createdAt,
  };
}

const MESSAGE_POPULATE = [
  { path: "attachment", select: "kind mime size name duration scanStatus purgedAt" },
  { path: "replyTo", select: "senderName text kind deletedAt attachment", populate: { path: "attachment", select: "kind" } },
];

async function unreadCount(conversationId, member) {
  return Message.countDocuments({ conversation: conversationId, createdAt: { $gt: member.lastReadAt }, sender: { $ne: member.user }, deletedAt: null });
}


async function conversationView(conversation, member, user, { withUnread = true } = {}) {
  const base = {
    id: conversation._id,
    type: conversation.type,
    title: conversation.title,
    status: conversation.status,
    statusReason: conversation.statusReason,
    lastMessage: conversation.lastMessage?.at ? conversation.lastMessage : null,
    lastMessageAt: conversation.lastMessageAt,
    unread: withUnread ? await unreadCount(conversation._id, member) : 0,
    muted: memberMuted(member),
    mutedUntil: member?.muteForever ? null : member?.mutedUntil || null,
    muteForever: Boolean(member?.muteForever),
  };
  if (conversation.type === "direct") {
    const other = await Member.findOne({ conversation: conversation._id, user: { $ne: user._id } }).sort({ createdAt: -1 }).populate("user", "name role").lean();
    base.other = other?.user ? { id: other.user._id, name: other.user.name, role: other.user.role } : null;
    base.title = other?.user?.name || "محادثة";
    base.subtitle = access.ROLE_LABELS[other?.user?.role] || "";
    base.otherReadAt = other?.lastReadAt || null;
  } else if (conversation.type === "halaqa") {
    base.subtitle = conversation.program ? "غرفة مجموعة البرنامج" : "غرفة الحلقة";
    base.program = conversation.program || null;
  } else {
    base.subtitle = conversation.type === "custom" ? "مجموعة مخصصة" : conversation.type === "admin_teachers" ? "غرفة الإدارة والمعلمين" : "غرفة الإدارة والمشرفين";
  }
  return base;
}

// ===== القائمة =====
exports.listConversations = catchAsync(async (req, res) => {
  access.assertChatRole(req.user);
  await access.syncForUser(req.user);
  const members = await Member.find({ user: req.user._id, active: true }).lean();
  const conversations = await Conversation.find({ _id: { $in: members.map((m) => m.conversation) } }).lean();
  const byId = new Map(members.map((m) => [sid(m.conversation), m]));
  const data = await Promise.all(conversations.map((c) => conversationView(c, byId.get(sid(c._id)), req.user)));
  // المحادثة الخاصة بدون رسائل لا تظهر في القائمة (تظهر عند أول رسالة)
  const visible = data.filter((c) => c.type !== "direct" || c.lastMessageAt);
  visible.sort((a, b) => new Date(b.lastMessageAt || 0) - new Date(a.lastMessageAt || 0));
  res.json({ success: true, data: visible, unread: visible.reduce((sum, c) => sum + c.unread, 0) });
});

exports.unreadTotal = catchAsync(async (req, res) => {
  access.assertChatRole(req.user);
  const members = await Member.find({ user: req.user._id, active: true }).lean();
  const counts = await Promise.all(members.map((m) => unreadCount(m.conversation, m)));
  res.json({ success: true, data: { unread: counts.reduce((a, b) => a + b, 0) } });
});

exports.muteConversation = catchAsync(async (req, res) => {
  const { membership } = await access.accessConversation(req.user, req.params.id);
  const duration = req.body?.duration;
  const durations = { hour: 60, "8hours": 8 * 60, "24hours": 24 * 60, week: 7 * 24 * 60 };
  if (![...Object.keys(durations), "forever", "off"].includes(duration)) throw new AppError("مدة الكتم غير صحيحة", 400);
  const update = duration === "off"
    ? { mutedUntil: null, muteForever: false }
    : duration === "forever"
      ? { mutedUntil: null, muteForever: true }
      : { mutedUntil: new Date(Date.now() + durations[duration] * 60 * 1000), muteForever: false };
  await Member.updateOne({ _id: membership._id }, update);
  res.json({ success: true, data: { muted: duration !== "off", mutedUntil: update.mutedUntil || null, muteForever: update.muteForever } });
});

// ===== المحادثات الخاصة =====
exports.listContacts = catchAsync(async (req, res) => {
  access.assertChatRole(req.user);
  const contacts = await access.contactsFor(req.user);
  res.json({ success: true, data: contacts.map((u) => ({ id: u._id, name: u.name, role: u.role, roleLabel: access.ROLE_LABELS[u.role] })) });
});

exports.openDirect = catchAsync(async (req, res) => {
  access.assertChatRole(req.user);
  const otherId = objectId(req.body?.userId, "اختر الشخص");
  const other = await User.findById(otherId).select("name role active").lean();
  if (!other || !(await access.canDirect(req.user, other))) throw new AppError("لا يمكنك مراسلة هذا الشخص", 403);
  const key = access.directKey(req.user._id, other._id);
  let conversation = await Conversation.findOne({ type: "direct", directKey: key });
  if (!conversation) {
    try {
      conversation = await Conversation.create({ type: "direct", directKey: key, createdBy: req.user._id });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      conversation = await Conversation.findOne({ type: "direct", directKey: key });
    }
  }
  // الطرفان أعضاء دائمًا في محادثتهم الخاصة (التاريخ يبقى حتى لو تغيّرت العلاقة)
  for (const [userId, role] of [[req.user._id, req.user.role], [other._id, other.role]]) {
    try {
      await Member.updateOne({ conversation: conversation._id, user: userId, active: true }, { $setOnInsert: { role, source: "direct", lastReadAt: new Date(0) } }, { upsert: true });
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
  }
  res.status(201).json({ success: true, data: { id: conversation._id } });
});

// ===== محادثة واحدة =====
exports.getConversation = catchAsync(async (req, res) => {
  const { conversation, membership } = await access.accessConversation(req.user, req.params.id);
  const view = await conversationView(conversation.toObject(), membership, req.user);
  const state = await access.sendState(req.user, conversation);
  let members = [];
  if (conversation.type !== "direct") {
    const list = await Member.find({ conversation: conversation._id, active: true }).populate("user", "name role").lean();
    members = list.filter((m) => m.user).map((m) => ({ id: m.user._id, name: m.user.name, role: m.user.role, roleLabel: access.ROLE_LABELS[m.user.role] }))
      .sort((a, b) => ["admin", "supervisor", "teacher", "parent"].indexOf(a.role) - ["admin", "supervisor", "teacher", "parent"].indexOf(b.role));
  }
  res.json({
    success: true,
    data: {
      ...view, ...state, members, memberCount: members.length || 2,
      receipts: await receipts.summary(conversation._id, req.user._id),
      canModerate: req.user.role === "admin" && conversation.type !== "direct",
      deleteWindowMinutes: DELETE_WINDOW_MS / 60000,
    },
  });
});

exports.listMessages = catchAsync(async (req, res) => {
  const { conversation } = await access.accessConversation(req.user, req.params.id);
  const filter = { conversation: conversation._id };
  if (req.query.before) {
    const before = await Message.findOne({ _id: objectId(req.query.before, "مؤشر غير صحيح"), conversation: conversation._id }).select("createdAt").lean();
    if (before) filter.$or = [{ createdAt: { $lt: before.createdAt } }, { createdAt: before.createdAt, _id: { $lt: before._id } }];
  }
  const limitN = Math.min(Math.max(parseInt(req.query.limit, 10) || PAGE, 1), 60);
  const items = await Message.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limitN + 1).populate(MESSAGE_POPULATE).lean();
  const hasMore = items.length > limitN;
  res.json({ success: true, data: items.slice(0, limitN).reverse().map(messageView), hasMore });
});

exports.searchMessages = catchAsync(async (req, res) => {
  const { conversation } = await access.accessConversation(req.user, req.params.id);
  const q = String(req.query.q || "").trim().replace(/\s+/g, " ").slice(0, 100);
  if (q.length < 2) return res.json({ success: true, data: [] });
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const items = await Message.find({ conversation: conversation._id, deletedAt: null, text: { $regex: escaped, $options: "i" } })
    .sort({ createdAt: -1 }).limit(30).populate(MESSAGE_POPULATE).lean();
  res.json({ success: true, data: items.map(messageView) });
});

async function notifyRecipients(conversation, message, sender) {
  const recipients = await Member.find({ conversation: conversation._id, active: true, user: { $ne: sender._id } }).lean();
  const preview = message.text ? clip(message.text, 120) : KIND_PREVIEW[message.attachmentKind] || "رسالة جديدة";
  const title = conversation.type === "direct" ? `رسالة جديدة من ${sender.name}` : `رسالة جديدة في ${conversation.title}`;
  const body = conversation.type === "direct" ? preview : `${sender.name}: ${preview}`;
  // لكل رسالة event مستقل: Message ID يمنع إعادة إرسال نفس الحدث، ولا يسقط الرسائل المتتالية.
  // tag يبقى للمحادثة كي يعرض الجهاز أحدث نشاط بدل تكديس عشرات الإشعارات.
  const place = conversation.type === "direct" ? null : conversation.title;
  const entries = await Promise.all(recipients.map(async (m) => ({
    user: m.user, type: "message", key: `message:${conversation._id}:${message.id}`,
    title, body, link: `/dashboard/messages/${conversation._id}`,
    push: {
      sender: sender.name, place, room: conversation.type, preview,
      tag: `msg-${conversation._id}`, eventId: String(message.id),
      unread: await unreadCount(conversation._id, m),
      category: messageCategory(conversation), suppressed: memberMuted(m),
    },
  })));
  await notify(entries);
  return recipients.map((m) => m.user);
}

exports.sendMessage = catchAsync(async (req, res) => {
  const { conversation } = await access.accessConversation(req.user, req.params.id);
  const state = await access.sendState(req.user, conversation);
  if (!state.canSend) throw new AppError(state.reason, 403);
  const body = req.body || {};
  const clientKey = typeof body.clientKey === "string" && /^[\w-]{8,64}$/.test(body.clientKey) ? body.clientKey : undefined;
  if (clientKey) {
    const existing = await Message.findOne({ sender: req.user._id, clientKey }).populate(MESSAGE_POPULATE).lean();
    if (existing) {
      if (sid(existing.conversation) !== sid(conversation._id)) throw new AppError("مفتاح الرسالة مستخدم", 409);
      return res.json({ success: true, duplicate: true, data: messageView(existing) });
    }
  }
  limit(`msg:${req.user._id}`, 30, 60 * 1000);
  const text = parseText(body.text);
  let attachment = null;
  if (body.attachmentId) {
    attachment = await Attachment.findOne({ _id: objectId(body.attachmentId, "المرفق غير صحيح"), conversation: conversation._id, uploader: req.user._id, message: null });
    if (!attachment) throw new AppError("المرفق غير موجود أو مستخدم بالفعل", 400);
    if (attachment.scanStatus === "infected") throw new AppError("لا يمكن إرسال هذا الملف: كشف الفحص أنه غير آمن", 400);
  }
  if (!text && !attachment) throw new AppError("اكتب رسالة أو أرفق ملفًا", 400);
  let replyTo = null;
  if (body.replyTo) {
    replyTo = await Message.findOne({ _id: objectId(body.replyTo, "الرسالة غير صحيحة"), conversation: conversation._id }).select("_id").lean();
    if (!replyTo) throw new AppError("الرسالة التي ترد عليها غير موجودة", 400);
  }
  let message;
  try {
    // المرسل دائمًا المستخدم الحالي من التوكن — لا يُقبل أي حقل sender من الطلب
    message = await Message.create({
      conversation: conversation._id, sender: req.user._id, senderName: req.user.name, senderRole: req.user.role,
      kind: attachment ? "attachment" : "text", text: text || undefined, attachment: attachment?._id || null,
      replyTo: replyTo?._id || null, clientKey,
    });
  } catch (error) {
    if (error?.code === 11000 && clientKey) {
      const existing = await Message.findOne({ sender: req.user._id, clientKey }).populate(MESSAGE_POPULATE).lean();
      return res.json({ success: true, duplicate: true, data: messageView(existing) });
    }
    throw error;
  }
  if (attachment) await Attachment.updateOne({ _id: attachment._id, message: null }, { message: message._id });
  const preview = text ? clip(text, 120) : KIND_PREVIEW[attachment.kind];
  await Conversation.updateOne({ _id: conversation._id }, {
    lastMessage: { text: preview, kind: message.kind, senderName: req.user.name, at: message.createdAt },
    lastMessageAt: message.createdAt,
  });
  // المرسل قرأ محادثته حتى رسالته
  await Member.updateOne({ conversation: conversation._id, user: req.user._id, active: true }, { lastReadAt: message.createdAt });
  const full = await Message.findById(message._id).populate(MESSAGE_POPULATE).lean();
  const view = messageView(full);
  const recipients = await notifyRecipients(conversation, { id: view.id, text, attachmentKind: attachment?.kind }, req.user);
  events.publish([...recipients, req.user._id], "message", { conversationId: conversation._id, message: view, category: messageCategory(conversation) });
  res.status(201).json({ success: true, data: view });
});

// PUT /api/chat/messages/:id/reaction { emoji } — تفاعل واحد لكل عضو؛ null يزيله
exports.reactToMessage = catchAsync(async (req, res) => {
  const emoji = req.body?.emoji ?? null;
  if (emoji !== null && !REACTIONS.includes(emoji)) throw new AppError("التفاعل غير متاح", 400);
  const id = objectId(req.params.id, "الرسالة غير صحيحة");
  const message = await Message.findById(id).select("conversation sender deletedAt").lean();
  if (!message) throw new AppError("الرسالة غير موجودة", 404);
  const { conversation } = await access.accessConversation(req.user, message.conversation);
  const state = await access.sendState(req.user, conversation);
  if (!state.canSend) throw new AppError(state.reason, 403);
  if (message.deletedAt) throw new AppError("تم حذف هذه الرسالة", 400);
  limit(`react:${req.user._id}`, 60, 60 * 1000);
  // خطوة واحدة ذرية: ضغطات متزامنة لا تضيف تفاعلين لنفس العضو
  const others = { $filter: { input: { $ifNull: ["$reactions", []] }, cond: { $ne: ["$$this.user", req.user._id] } } };
  const updated = await Message.findOneAndUpdate({ _id: id, deletedAt: null }, [
    { $set: { reactions: { $concatArrays: [others, emoji ? [{ user: req.user._id, emoji: { $literal: emoji } }] : []] } } },
  ], { returnDocument: "after", updatePipeline: true }).select("reactions").lean();
  if (!updated) throw new AppError("تم حذف هذه الرسالة", 400);
  const reactions = reactionsView(updated.reactions);
  const members = await Member.find({ conversation: conversation._id, active: true }).lean();
  events.publish(members.map((m) => m.user), "reaction", { conversationId: conversation._id, messageId: id, reactions });
  const owner = members.find((m) => sid(m.user) === sid(message.sender));
  if (emoji && owner && sid(owner.user) !== sid(req.user._id)) {
    await notify([{
      user: owner.user, type: "message", key: `message:${conversation._id}:reaction:${id}:${req.user._id}`,
      title: `${req.user.name} تفاعل مع رسالتك ${emoji}`, body: conversation.type === "direct" ? "" : conversation.title,
      link: `/dashboard/messages/${conversation._id}`,
      push: { sender: req.user.name, action: `تفاعل مع رسالتك ${emoji}`, tag: `reaction-${id}`, category: messageCategory(conversation), suppressed: memberMuted(owner) },
    }]);
  }
  res.json({ success: true, data: { reactions } });
});

exports.markRead = catchAsync(async (req, res) => {
  const { conversation, membership } = await access.accessConversation(req.user, req.params.id);
  const now = new Date();
  await Member.updateOne({ _id: membership._id }, { lastReadAt: now });
  await Notification.updateMany(
    { user: req.user._id, type: "message", readAt: null, key: { $regex: `^message:${conversation._id}:` } },
    { readAt: now },
  );
  const others = await Member.find({ conversation: conversation._id, active: true, user: { $ne: req.user._id } }).select("user").lean();
  events.publish(others.map((m) => m.user), "read", { conversationId: conversation._id, userId: req.user._id, at: now });
  events.publish([req.user._id], "unread", { conversationId: conversation._id });
  res.json({ success: true, data: { readAt: now } });
});

// GET /api/chat/conversations/:id/receipts — حدود الوصول والقراءة عند الجميع
exports.conversationReceipts = catchAsync(async (req, res) => {
  const { conversation } = await access.accessConversation(req.user, req.params.id);
  res.json({ success: true, data: await receipts.summary(conversation._id, req.user._id) });
});

// GET /api/chat/messages/:id/receipts — من شاف الرسالة: لمرسلها فقط
exports.messageReceipts = catchAsync(async (req, res) => {
  const message = await Message.findById(objectId(req.params.id, "الرسالة غير صحيحة")).select("conversation sender createdAt deletedAt").lean();
  if (!message) throw new AppError("الرسالة غير موجودة", 404);
  await access.accessConversation(req.user, message.conversation);
  if (sid(message.sender) !== sid(req.user._id)) throw new AppError("تفاصيل القراءة تظهر لمرسل الرسالة فقط", 403);
  if (message.deletedAt) throw new AppError("تم حذف هذه الرسالة", 400);
  res.json({ success: true, data: await receipts.forMessage(message) });
});

// POST /api/chat/delivered — التطبيق المفتوح استلم الرسائل
exports.markDelivered = catchAsync(async (req, res) => {
  access.assertChatRole(req.user);
  await receipts.deliver(req.user._id);
  res.json({ success: true });
});

exports.deleteMessage = catchAsync(async (req, res) => {
  const message = await Message.findById(objectId(req.params.id, "الرسالة غير صحيحة"));
  if (!message) throw new AppError("الرسالة غير موجودة", 404);
  const { conversation } = await access.accessConversation(req.user, message.conversation);
  if (message.deletedAt) return res.json({ success: true, data: { id: message._id, deleted: true } });
  const own = sid(message.sender) === sid(req.user._id);
  const moderator = req.user.role === "admin" && conversation.type !== "direct";
  if (own && Date.now() - message.createdAt.getTime() > DELETE_WINDOW_MS && !moderator) {
    throw new AppError("يمكن حذف الرسالة خلال 15 دقيقة من إرسالها فقط", 403);
  }
  if (!own && !moderator) throw new AppError("لا يمكنك حذف رسالة شخص آخر", 403);
  message.deletedAt = new Date();
  message.deletedBy = req.user._id;
  await message.save();
  if (!own) {
    await audit.record(req.user, {
      action: "chat.message_delete",
      entity: { type: "conversation", id: conversation._id, label: conversation.title },
      summary: `حذف رسالة ${message.senderName} في ${conversation.title}`,
      meta: { message: message._id },
    });
  }
  if (conversation.lastMessageAt && conversation.lastMessageAt.getTime() === message.createdAt.getTime()) {
    await Conversation.updateOne({ _id: conversation._id }, { "lastMessage.text": "تم حذف هذه الرسالة", "lastMessage.kind": "text" });
  }
  const members = await Member.find({ conversation: conversation._id, active: true }).select("user").lean();
  events.publish(members.map((m) => m.user), "deleted", { conversationId: conversation._id, messageId: message._id });
  res.json({ success: true, data: { id: message._id, deleted: true } });
});

// ===== المرفقات =====
exports.uploadAttachment = catchAsync(async (req, res) => {
  if (!storage.enabled()) throw new AppError("إرسال المرفقات غير مفعّل حاليًا على الخادم", 503);
  const { conversation } = await access.accessConversation(req.user, req.params.id);
  const state = await access.sendState(req.user, conversation);
  if (!state.canSend) throw new AppError(state.reason, 403);
  limit(`upload:${req.user._id}`, 20, 10 * 60 * 1000);
  const buffer = req.body;
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new AppError("الملف فارغ", 400);
  let rawName = "";
  try { rawName = decodeURIComponent(String(req.get("X-File-Name") || "")); } catch { rawName = ""; }
  if (BLOCKED_EXT.test(rawName.trim())) throw new AppError("هذا النوع من الملفات غير مسموح", 415);
  const type = sniff(buffer);
  if (!type) throw new AppError("نوع الملف غير مسموح. المسموح: الصور، PDF، الفيديو، الصوت، ومستندات Word/Excel/PowerPoint", 415);
  let kind = type.kind;
  if (req.get("X-Voice") === "1") {
    if (kind !== "audio" && !(kind === "video" && /webm|mp4/.test(type.mime))) throw new AppError("التسجيل الصوتي غير صالح", 415);
    kind = "voice";
  }
  const limits = LIMITS[kind];
  if (buffer.length > limits.maxSize) throw new AppError(`حجم الملف أكبر من المسموح (${Math.round(limits.maxSize / MB)} ميجابايت)`, 413);
  let duration = null;
  if (["audio", "voice", "video"].includes(kind)) {
    const parsed = /mp4|quicktime/.test(type.mime) ? mp4Duration(buffer) : null;
    const declared = Number(req.get("X-Duration"));
    duration = parsed ?? (Number.isFinite(declared) && declared > 0 ? declared : null);
    if (kind === "voice" && !duration) throw new AppError("مدة التسجيل غير معروفة. أعد التسجيل", 400);
    if (duration && duration > limits.maxDuration + 1) {
      throw new AppError(`المدة أطول من المسموح (${Math.round(limits.maxDuration / 60)} دقائق)`, 413);
    }
    if (duration) duration = Math.round(duration * 10) / 10;
  }
  // الصوت المسجل في المتصفح قد يُكتشف كـ video/webm (حاوية واحدة) — نعرضه كصوت
  const mime = kind === "voice" ? type.mime.replace(/^video\//, "audio/") : type.mime;
  const fallback = kind === "voice" ? `تسجيل-صوتي.${EXT[mime] || "webm"}` : `ملف.${EXT[mime] || "bin"}`;
  const name = safeName(rawName, fallback);
  const key = await storage.save(buffer);
  const attachment = await Attachment.create({
    conversation: conversation._id, uploader: req.user._id, kind, mime, size: buffer.length, name, storageKey: key, duration, scanStatus: "pending",
  });
  // الفحص في الخلفية — الملف مقفول حتى تكتمل النتيجة clean
  scanner.enqueue(attachment._id);
  res.status(201).json({ success: true, data: attachmentView(attachment) });
});

exports.downloadAttachment = catchAsync(async (req, res) => {
  const attachment = await Attachment.findById(objectId(req.params.id, "المرفق غير صحيح")).lean();
  if (!attachment) throw new AppError("المرفق غير موجود", 404);
  // نفس قاعدة الوصول للمحادثة + المرفق غير المرسل لرافعه فقط + مرفق رسالة محذوفة غير متاح
  await access.accessConversation(req.user, attachment.conversation);
  if (!attachment.message && sid(attachment.uploader) !== sid(req.user._id)) throw new AppError("المرفق غير موجود", 404);
  if (attachment.message) {
    const message = await Message.findById(attachment.message).select("deletedAt").lean();
    if (!message || message.deletedAt) throw new AppError("المرفق غير موجود", 404);
  }
  const scan = attachment.scanStatus || "pending";
  if (scan === "infected") throw new AppError("تم حظر هذا الملف لأن الفحص كشف أنه غير آمن", 410, "SCAN_INFECTED");
  if (attachment.purgedAt) throw new AppError("الملف لم يعد متاحًا", 410, "FILE_PURGED");
  if (scan === "pending") throw new AppError("جاري فحص الملف للتأكد من سلامته. حاول بعد لحظات", 409, "SCAN_PENDING");
  if (scan !== "clean") throw new AppError("تعذر فحص الملف حاليًا، وسيُعاد فحصه تلقائيًا. لا يمكن فتحه قبل التأكد من سلامته", 409, "SCAN_FAILED");
  if (!storage.enabled() || !(await storage.exists(attachment.storageKey))) throw new AppError("الملف غير متاح حاليًا", 404);
  const disposition = req.query.download === "1" ? "attachment" : "inline";
  res.set({
    "Content-Type": attachment.mime,
    "Content-Length": String(attachment.size),
    "Content-Disposition": `${disposition}; filename="file.${EXT[attachment.mime] || "bin"}"; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  const stream = storage.openRead(attachment.storageKey);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
});

// ===== التحديث الفوري =====
exports.stream = (req, res, next) => {
  try {
    access.assertChatRole(req.user);
  } catch (error) {
    return next(error);
  }
  const { _id: userId, tokenVersion = 0 } = req.user;
  events.subscribe(req, res, async () => {
    const user = await User.findById(userId).select("active tokenVersion").lean();
    return Boolean(user?.active && (user.tokenVersion || 0) === tokenVersion);
  });
};

// ===== ربط الحلقات: إنشاء الغرفة تلقائيًا عند إنشاء/تعديل الحلقة (فشلها لا يُفشل العملية الأصلية) =====
exports.syncHalaqaRoomSafe = async (halaqaId) => {
  try {
    const result = await access.syncHalaqaRoom(halaqaId);
    if (result?.changed && (result.changed.added.length || result.changed.removed.length)) {
      events.publish([...result.changed.added, ...result.changed.removed], "conversations", { conversationId: result.conversation._id });
    }
  } catch (error) {
    console.error("[chat] halaqa room sync failed:", error.message);
  }
};

// غرف مجموعات البرنامج بعد أي تغيير في التسجيل/المجموعات (فشلها لا يُفشل العملية الأصلية)
exports.syncProgramRoomsSafe = async (programId) => {
  try {
    const results = await access.syncProgramRooms(programId);
    results.forEach((result) => {
      if (result.changed.added.length || result.changed.removed.length) {
        events.publish([...result.changed.added, ...result.changed.removed], "conversations", { conversationId: result.conversation._id });
      }
    });
  } catch (error) {
    console.error("[chat] program rooms sync failed:", error.message);
  }
};

// ===== رسائل النظام في غرفة الحلقة (تقرير الجلسة / أول الحاضرين) =====
// key يمنع التكرار: نفس المفتاح يحدّث البطاقة الموجودة بدل إرسال رسالة جديدة.
// فشل الإرسال لا يُفشل العملية الأصلية. onlyIfExists: تحديث بطاقة موجودة فقط (بدون إرسال جديد).
// البحث عن البطاقة بالغرفة والمفتاح (وليس المرسل) حتى لو عدّلها مستخدم غير من أرسلها.
exports.postToHalaqaRoom = async ({ halaqaId, sender, kind, text, payload, key, onlyIfExists = false }) => {
  try {
    const synced = await access.syncHalaqaRoom(halaqaId);
    const conversation = synced?.conversation || await Conversation.findOne({ type: "halaqa", halaqa: halaqaId });
    if (!conversation || conversation.status !== "active") return null;
    const existing = await Message.findOne({ conversation: conversation._id, clientKey: key });
    if (!existing && onlyIfExists) return null;
    if (existing) {
      await Message.updateOne({ _id: existing._id }, { text, payload });
      const full = await Message.findById(existing._id).populate(MESSAGE_POPULATE).lean();
      const members = await Member.find({ conversation: conversation._id, active: true }).select("user").lean();
      events.publish(members.map((m) => m.user), "message", { conversationId: conversation._id, message: messageView(full), category: messageCategory(conversation) });
      return { id: existing._id, updated: true };
    }
    const message = await Message.create({
      conversation: conversation._id, sender: sender._id, senderName: sender.name, senderRole: sender.role,
      kind, text, payload, clientKey: key,
    });
    await Conversation.updateOne({ _id: conversation._id }, {
      lastMessage: { text: clip(text, 120), kind, senderName: sender.name, at: message.createdAt },
      lastMessageAt: message.createdAt,
    });
    const full = await Message.findById(message._id).populate(MESSAGE_POPULATE).lean();
    const view = messageView(full);
    const recipients = await notifyRecipients(conversation, { id: view.id, text }, sender);
    events.publish([...recipients, sender._id], "message", { conversationId: conversation._id, message: view, category: messageCategory(conversation) });
    return { id: message._id, updated: false };
  } catch (error) {
    if (error?.code === 11000) return null;
    console.error(`[chat] ${kind} post failed:`, error.message);
    return null;
  }
};

exports._internals = { messageView, Halaqa };
