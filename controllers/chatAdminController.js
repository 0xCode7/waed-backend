// إدارة الغرف والأعضاء — للإدارة فقط (allowTo("admin") في المسارات). كل عملية تُسجل في سجل العمليات.
const mongoose = require("mongoose");
const Conversation = require("../models/conversationModel");
const Member = require("../models/conversationMemberModel");
const User = require("../models/userModel");
const Halaqa = require("../models/halaqaModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const audit = require("../utils/audit");
const events = require("../utils/chatEvents");
const access = require("../utils/chatAccess");

const GROUP_TYPES = ["halaqa", "admin_teachers", "admin_supervisors", "custom"];
const STATUS_LABELS = { active: "نشطة", paused: "موقوفة مؤقتًا", closed: "مغلقة", archived: "مؤرشفة" };
const LEFT_REASONS = { out_of_scope: "خرج من نطاق الغرفة", removed_by_admin: "أزالته الإدارة" };

const objectId = (value, message) => {
  if (!mongoose.isValidObjectId(value)) throw new AppError(message, 400);
  return new mongoose.Types.ObjectId(String(value));
};

async function loadRoom(id) {
  const room = await Conversation.findOne({ _id: objectId(id, "الغرفة غير صحيحة"), type: { $in: GROUP_TYPES } });
  if (!room) throw new AppError("الغرفة غير موجودة", 404);
  if (room.type === "halaqa") return (await access.syncHalaqaRoom(room.halaqa))?.conversation || room;
  if (room.autoMembers) return (await access.syncStaffRoom(room.type)).conversation;
  return room;
}

async function roomSummary(room) {
  const memberCount = await Member.countDocuments({ conversation: room._id, active: true });
  return {
    id: room._id, type: room.type, title: room.title, status: room.status, statusLabel: STATUS_LABELS[room.status],
    statusReason: room.statusReason, autoMembers: room.autoMembers, halaqa: room.halaqa, program: room.program || null, memberCount,
    lastMessageAt: room.lastMessageAt,
  };
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// GET /chat/admin/rooms?q=&type=&status= — البحث باسم الغرفة أو باسم أحد أعضائها
exports.listRooms = catchAsync(async (req, res) => {
  await access.syncForUser(req.user);
  const filter = { type: { $in: GROUP_TYPES } };
  if (GROUP_TYPES.includes(req.query.type)) filter.type = req.query.type;
  if (["active", "paused", "closed", "archived"].includes(req.query.status)) filter.status = req.query.status;
  const q = String(req.query.q || "").trim().slice(0, 60);
  if (q) {
    const users = await User.find({ name: { $regex: escape(q), $options: "i" } }).select("_id").limit(200).lean();
    const memberRooms = await Member.distinct("conversation", { user: { $in: users.map((u) => u._id) }, active: true });
    filter.$or = [{ title: { $regex: escape(q), $options: "i" } }, { _id: { $in: memberRooms } }];
  }
  const rooms = await Conversation.find(filter).sort({ type: 1, title: 1 }).limit(300).lean();
  res.json({ success: true, data: await Promise.all(rooms.map(roomSummary)) });
});

// POST /chat/admin/rooms { title, type, members: [] } — غرفة يدوية مختارة العضوية
exports.createRoom = catchAsync(async (req, res) => {
  const body = req.body || {};
  if (!["admin_teachers", "admin_supervisors", "custom"].includes(body.type)) throw new AppError("نوع الغرفة غير صحيح", 400);
  const title = typeof body.title === "string" ? body.title.trim().replace(/\s+/g, " ") : "";
  if (title.length < 3 || title.length > 100) throw new AppError("اسم الغرفة بين 3 و100 حرف", 400);
  const allowed = access.ROOM_ROLES[body.type];
  const ids = [...new Set((Array.isArray(body.members) ? body.members : []).map(String))].filter((id) => mongoose.isValidObjectId(id)).slice(0, 500);
  const users = await User.find({ _id: { $in: ids }, active: true, role: { $in: allowed } }).select("_id role name").lean();
  if (!users.length) throw new AppError("اختر عضوًا واحدًا على الأقل", 400);
  const room = await Conversation.create({ type: body.type, title, autoMembers: false, createdBy: req.user._id });
  const now = new Date();
  const toAdd = [{ _id: req.user._id, role: "admin" }, ...users.filter((u) => String(u._id) !== String(req.user._id))];
  await Member.insertMany(toAdd.map((u) => ({ conversation: room._id, user: u._id, role: u.role, source: "manual", addedBy: req.user._id, lastReadAt: now })));
  await audit.record(req.user, {
    action: "chat.room_create",
    entity: { type: "conversation", id: room._id, label: title },
    summary: `إنشاء غرفة ${title} (${toAdd.length} عضو)`,
    meta: { type: body.type, members: toAdd.map((u) => u._id) },
  });
  events.publish(toAdd.map((u) => u._id), "conversations", { conversationId: room._id });
  res.status(201).json({ success: true, data: await roomSummary(room) });
});

// GET /chat/admin/rooms/:id — الأعضاء الحاليون + سجل العضوية
exports.getRoom = catchAsync(async (req, res) => {
  const room = await loadRoom(req.params.id);
  const all = await Member.find({ conversation: room._id }).populate("user", "name role phone active").populate("addedBy removedBy", "name").sort({ createdAt: -1 }).lean();
  const view = (m) => ({
    id: m._id, user: m.user ? { id: m.user._id, name: m.user.name, role: m.user.role, roleLabel: access.ROLE_LABELS[m.user.role], phone: m.user.phone, avatar: null, active: m.user.active } : null,
    source: m.source, joinedAt: m.joinedAt, leftAt: m.leftAt, leftReason: m.leftReason, leftReasonLabel: LEFT_REASONS[m.leftReason] || null,
    addedBy: m.addedBy?.name || null, removedBy: m.removedBy?.name || null, active: m.active,
  });
  const halaqa = room.halaqa ? await Halaqa.findById(room.halaqa).select("name active").lean() : null;
  res.json({
    success: true,
    data: {
      ...(await roomSummary(room)),
      halaqa: halaqa ? { id: halaqa._id, name: halaqa.name, active: halaqa.active } : null,
      members: all.filter((m) => m.active).map(view),
      history: all.map(view).slice(0, 300),
    },
  });
});

const candidateFilter = (q, excluded = []) => ({
  role: { $in: access.ROOM_ROLES.custom }, active: true, _id: { $nin: excluded },
  ...(q ? { $or: [{ name: { $regex: escape(q), $options: "i" } }, { phone: { $regex: escape(q), $options: "i" } }] } : {}),
});
const candidateView = (u) => ({ id: u._id, name: u.name, role: u.role, roleLabel: access.ROLE_LABELS[u.role], phone: u.phone, avatar: null });

// GET /chat/admin/candidates?q= — بحث الإدارة قبل إنشاء مجموعة مخصصة
exports.searchCandidates = catchAsync(async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 60);
  const users = await User.find(candidateFilter(q)).select("name role phone").sort({ role: 1, name: 1 }).limit(50).lean();
  res.json({ success: true, data: users.map(candidateView) });
});

// GET /chat/admin/rooms/:id/candidates?q= — من يمكن إضافته
exports.candidates = catchAsync(async (req, res) => {
  const room = await loadRoom(req.params.id);
  const active = await Member.distinct("user", { conversation: room._id, active: true });
  const q = String(req.query.q || "").trim().slice(0, 60);
  const filter = candidateFilter(q, active);
  filter.role = { $in: access.ROOM_ROLES[room.type] };
  const users = await User.find(filter).select("name role phone").sort({ role: 1, name: 1 }).limit(50).lean();
  res.json({ success: true, data: users.map(candidateView) });
});

async function addUsers(room, rawIds, actor) {
  const ids = [...new Set((Array.isArray(rawIds) ? rawIds : []).map(String))];
  if (!ids.length || ids.length > 500 || ids.some((id) => !mongoose.isValidObjectId(id))) throw new AppError("اختر أعضاء صالحين", 400);
  const active = await Member.distinct("user", { conversation: room._id, user: { $in: ids }, active: true });
  const activeSet = new Set(active.map(String));
  const users = await User.find({ _id: { $in: ids.filter((id) => !activeSet.has(id)) }, active: true, role: { $in: access.ROOM_ROLES[room.type] } }).select("name role").lean();
  if (!users.length) throw new AppError("لا يوجد أعضاء جدد صالحون للإضافة", 400);
  await Member.updateMany({ conversation: room._id, user: { $in: users.map((u) => u._id) }, excluded: true }, { excluded: false });
  const now = new Date();
  await Member.insertMany(users.map((u) => ({ conversation: room._id, user: u._id, role: u.role, source: "manual", addedBy: actor._id, lastReadAt: now })));
  await audit.record(actor, { action: "chat.member_add", entity: { type: "conversation", id: room._id, label: room.title }, summary: `إضافة ${users.length} عضو إلى غرفة ${room.title}`, meta: { users: users.map((u) => u._id) } });
  events.publish(users.map((u) => u._id), "conversations", { conversationId: room._id });
  return users;
}

exports.addMembers = catchAsync(async (req, res) => {
  const room = await loadRoom(req.params.id);
  const users = await addUsers(room, req.body?.userIds, req.user);
  res.status(201).json({ success: true, data: { added: users.length } });
});

// POST /chat/admin/rooms/:id/members { userId }
exports.addMember = catchAsync(async (req, res) => {
  const room = await loadRoom(req.params.id);
  const user = await User.findById(objectId(req.body?.userId, "اختر العضو")).select("name role active").lean();
  if (!user) throw new AppError("المستخدم غير موجود", 404);
  if (user.role === "student") throw new AppError("لا يمكن إضافة طالب إلى غرف المحادثة", 400);
  if (!user.active) throw new AppError("لا يمكن إضافة حساب موقوف", 400);
  if (!access.ROOM_ROLES[room.type].includes(user.role)) throw new AppError("هذا الدور غير مسموح في هذه الغرفة", 400);
  if (await Member.exists({ conversation: room._id, user: user._id, active: true })) throw new AppError("العضو موجود بالفعل في الغرفة", 409);
  // إعادة الإضافة تلغي استبعاده السابق من المزامنة التلقائية
  await Member.updateMany({ conversation: room._id, user: user._id, excluded: true }, { excluded: false });
  try {
    await Member.create({ conversation: room._id, user: user._id, role: user.role, source: "manual", addedBy: req.user._id, lastReadAt: new Date() });
  } catch (error) {
    if (error?.code === 11000) throw new AppError("العضو موجود بالفعل في الغرفة", 409);
    throw error;
  }
  await audit.record(req.user, {
    action: "chat.member_add",
    entity: { type: "conversation", id: room._id, label: room.title },
    summary: `إضافة ${user.name} إلى غرفة ${room.title}`,
    meta: { user: user._id, role: user.role },
  });
  events.publish([user._id], "conversations", { conversationId: room._id });
  res.status(201).json({ success: true });
});

// DELETE /chat/admin/rooms/:id/members/:userId — يغلق العضوية (السجل والرسائل تبقى)
exports.removeMember = catchAsync(async (req, res) => {
  const room = await loadRoom(req.params.id);
  const userId = objectId(req.params.userId, "العضو غير صحيح");
  const member = await Member.findOne({ conversation: room._id, user: userId, active: true }).populate("user", "name").lean();
  if (!member) throw new AppError("العضو غير موجود في الغرفة", 404);
  await Member.updateOne({ _id: member._id, active: true }, {
    active: false, leftAt: new Date(), leftReason: "removed_by_admin", removedBy: req.user._id, excluded: true,
  });
  await audit.record(req.user, {
    action: "chat.member_remove",
    entity: { type: "conversation", id: room._id, label: room.title },
    summary: `إزالة ${member.user?.name || "عضو"} من غرفة ${room.title}`,
    meta: { user: userId },
  });
  events.publish([userId], "conversations", { conversationId: room._id, removed: true });
  res.json({ success: true });
});

// PATCH /chat/admin/rooms/:id { status?, title? }
exports.updateRoom = catchAsync(async (req, res) => {
  const room = await loadRoom(req.params.id);
  const body = req.body || {};
  const set = {};
  if (body.status !== undefined) {
    if (!["active", "paused", "closed", "archived"].includes(body.status)) throw new AppError("حالة الغرفة غير صحيحة", 400);
    if (body.status === "active" && room.type === "halaqa") {
      const halaqa = await Halaqa.findById(room.halaqa).select("active").lean();
      if (!halaqa?.active) throw new AppError("لا يمكن تفعيل غرفة حلقة متوقفة. فعّل الحلقة أولًا", 400);
    }
    set.status = body.status;
    set.statusReason = body.status === "active" ? null : "admin";
  }
  if (body.title !== undefined) {
    if (room.type === "halaqa") throw new AppError("اسم غرفة الحلقة يتبع اسم الحلقة", 400);
    const title = typeof body.title === "string" ? body.title.trim().replace(/\s+/g, " ") : "";
    if (title.length < 3 || title.length > 100) throw new AppError("اسم الغرفة بين 3 و100 حرف", 400);
    set.title = title;
  }
  if (!Object.keys(set).length) throw new AppError("لا توجد تغييرات", 400);
  const updated = await Conversation.findByIdAndUpdate(room._id, set, { returnDocument: "after" });
  await audit.record(req.user, {
    action: set.status ? "chat.room_status" : "chat.room_update",
    entity: { type: "conversation", id: room._id, label: updated.title },
    summary: set.status ? `${{ active: "تفعيل", paused: "إيقاف مؤقت", closed: "إغلاق", archived: "أرشفة" }[set.status]} غرفة ${updated.title}` : `تعديل اسم الغرفة إلى ${updated.title}`,
    changes: Object.keys(set).filter((k) => k !== "statusReason").map((field) => ({ field, from: room[field], to: set[field] })),
  });
  const members = await Member.find({ conversation: room._id, active: true }).select("user").lean();
  events.publish(members.map((m) => m.user), "conversations", { conversationId: room._id });
  res.json({ success: true, data: await roomSummary(updated) });
});
