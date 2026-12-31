// سياسة المحادثات: من يراسل من، ومن عضو في أي غرفة — مصدر واحد تفرضه كل الـendpoints في الـBackend.
//
// المحادثات الخاصة المسموحة: إدارة↔معلم، إدارة↔مشرف، مشرف↔معلم (ضمن حلقاته)، ولي أمر↔مشرف حلقة ابنه (ومع الإدارة من خلال الطلبات).
// لا مراسلة خاصة بين ولي الأمر والمعلم في الاتجاهين (طلب الإدارة).
// غرفة الحلقة: معلم الحلقة + مشرفها + أولياء أمور طلابها النشطين + الإدارة. الطلاب لا يدخلون أي محادثة أبدًا.
// الحلقة المتوقفة: الغرفة مغلقة (قراءة فقط) لنفس الأعضاء.
// الخروج من النطاق يغلق العضوية (السجل يبقى) فيفقد العضو الوصول للرسائل القديمة والجديدة.
const mongoose = require("mongoose");
const Conversation = require("../models/conversationModel");
const Member = require("../models/conversationMemberModel");
const Halaqa = require("../models/halaqaModel");
const Student = require("../models/studentModel");
const User = require("../models/userModel");
const Enrollment = require("../models/enrollmentModel");
const Program = require("../models/programModel");
const AppError = require("./appError");

const CHAT_ROLES = ["admin", "teacher", "supervisor", "parent"];
const ROOM_ROLES = {
  halaqa: ["admin", "teacher", "supervisor", "parent"],
  admin_teachers: ["admin", "teacher"],
  admin_supervisors: ["admin", "supervisor"],
  custom: ["admin", "teacher", "supervisor", "parent"],
};
const STAFF_ROOM_TITLES = { admin_teachers: "الإدارة والمعلمون", admin_supervisors: "الإدارة والمشرفون" };
const ROLE_LABELS = { admin: "الإدارة", teacher: "معلم", supervisor: "مشرف", parent: "ولي أمر" };

const sid = (id) => String(id);
const isDup = (error) => error?.code === 11000;

function assertChatRole(user) {
  if (!CHAT_ROLES.includes(user.role)) throw new AppError("المحادثات غير متاحة لهذا الحساب", 403);
}

// ===== المحادثات الخاصة =====

// حلقات أبناء ولي الأمر (الأساسية + مجموعات البرامج المسجلين فيها حاليًا)
async function parentHalaqaIds(parentId) {
  const kids = await Student.find({ parent: parentId, active: true }).select("_id halaqa").lean();
  if (!kids.length) return [];
  const groups = await Enrollment.find({ student: { $in: kids.map((k) => k._id) }, status: "enrolled", group: { $ne: null } }).select("group").lean();
  return [...kids.map((k) => k.halaqa).filter(Boolean), ...groups.map((g) => g.group)];
}

// مشرفو حلقات أبناء ولي الأمر
async function parentSupervisorIds(parentId) {
  const ids = await parentHalaqaIds(parentId);
  if (!ids.length) return [];
  return (await Halaqa.distinct("supervisor", { _id: { $in: ids }, active: true, supervisor: { $ne: null } })).map(sid);
}

// أولياء أمور طلاب حلقات المشرف
async function supervisorParentIds(supervisorId) {
  const ids = (await Halaqa.find({ supervisor: supervisorId, active: true }).select("_id").lean()).map((h) => h._id);
  if (!ids.length) return [];
  const enrolled = await Enrollment.distinct("student", { group: { $in: ids }, status: "enrolled" });
  return (await Student.distinct("parent", { active: true, $or: [{ halaqa: { $in: ids } }, { _id: { $in: enrolled } }] })).filter(Boolean).map(sid);
}

async function canDirect(a, b) {
  if (!a || !b || sid(a._id) === sid(b._id) || !a.active || !b.active) return false;
  const pair = [a.role, b.role].sort().join(":");
  const [x, y] = [a, b];
  const find = (role) => (x.role === role ? x : y);
  switch (pair) {
    case "admin:teacher":
    case "admin:supervisor":
      return true;
    case "supervisor:teacher":
      return Boolean(await Halaqa.exists({ supervisor: find("supervisor")._id, teacher: find("teacher")._id, active: true }));
    case "parent:supervisor":
      return (await parentSupervisorIds(find("parent")._id)).includes(sid(find("supervisor")._id));
    default:
      return false;
  }
}

// قائمة من يستطيع المستخدم بدء محادثة خاصة معه
async function contactsFor(user) {
  const select = "name role";
  let filter;
  if (user.role === "admin") filter = { role: { $in: ["teacher", "supervisor"] } };
  else if (user.role === "supervisor") {
    const teachers = await Halaqa.distinct("teacher", { supervisor: user._id, active: true });
    const parents = await supervisorParentIds(user._id);
    filter = { $or: [{ role: "admin" }, { _id: { $in: teachers }, role: "teacher" }, { _id: { $in: parents }, role: "parent" }] };
  } else if (user.role === "teacher") {
    const supervisors = await Halaqa.distinct("supervisor", { teacher: user._id, active: true, supervisor: { $ne: null } });
    filter = { $or: [{ role: "admin" }, { _id: { $in: supervisors }, role: "supervisor" }] };
  } else if (user.role === "parent") {
    filter = { _id: { $in: await parentSupervisorIds(user._id) }, role: "supervisor" };
  } else return [];
  // $and حتى لا يستبدل شرط استبعاد المستخدم نفسه شرط _id الأصلي
  return User.find({ $and: [filter, { active: true, _id: { $ne: user._id } }] }).select(select).sort({ role: 1, name: 1 }).limit(500).lean();
}

const directKey = (a, b) => [sid(a), sid(b)].sort().join(":");

// ===== غرف الحلقات =====

async function desiredHalaqaMembers(halaqa) {
  const desired = new Map();
  const add = (id, role) => id && desired.set(sid(id), role);
  const admins = await User.find({ role: "admin", active: true }).select("_id").lean();
  admins.forEach((u) => add(u._id, "admin"));
  // الحلقة المتوقفة تبقى غرفتها مغلقة (قراءة فقط) لنفس الأعضاء — السجل متاح لهم ولا إرسال
  add(halaqa.teacher, "teacher");
  add(halaqa.supervisor, "supervisor");
  let parents;
  if (halaqa.program) {
    // مجموعة برنامج: أولياء أمور الطلاب المسجلين فعليًا (enrolled) + مشرفو البرنامج
    const program = await Program.findById(halaqa.program).select("supervisors").lean();
    const supervisors = await User.find({ _id: { $in: program?.supervisors || [] }, role: "supervisor", active: true }).select("_id").lean();
    supervisors.forEach((u) => add(u._id, "supervisor"));
    const enrolled = await Enrollment.distinct("student", { group: halaqa._id, status: "enrolled" });
    parents = await Student.distinct("parent", { _id: { $in: enrolled }, active: true });
  } else {
    parents = await Student.distinct("parent", { halaqa: halaqa._id, active: true });
  }
  const activeParents = await User.find({ _id: { $in: parents }, role: "parent", active: true }).select("_id").lean();
  activeParents.forEach((u) => add(u._id, "parent"));
  // المعلم والمشرف لازم حسابات نشطة بنفس الدور
  const staff = await User.find({ _id: { $in: [halaqa.teacher, halaqa.supervisor].filter(Boolean) }, active: true }).select("_id role").lean();
  const okStaff = new Set(staff.filter((u) => ["teacher", "supervisor"].includes(u.role)).map((u) => sid(u._id)));
  [halaqa.teacher, halaqa.supervisor].filter(Boolean).forEach((id) => { if (!okStaff.has(sid(id))) desired.delete(sid(id)); });
  return desired;
}

async function applyMembership(conversation, desired, { autoOnly = true } = {}) {
  const current = await Member.find({ conversation: conversation._id }).lean();
  const active = new Map(current.filter((m) => m.active).map((m) => [sid(m.user), m]));
  const excluded = new Set(current.filter((m) => m.excluded).map((m) => sid(m.user)));
  const changed = { added: [], removed: [] };
  const now = new Date();
  for (const [userId, role] of desired) {
    if (active.has(userId) || excluded.has(userId)) continue;
    try {
      await Member.create({ conversation: conversation._id, user: userId, role, source: "auto", lastReadAt: now });
      changed.added.push(userId);
    } catch (error) {
      if (!isDup(error)) throw error;
    }
  }
  for (const [userId, member] of active) {
    if (desired.has(userId)) continue;
    if (autoOnly && member.source !== "auto") continue;
    await Member.updateOne({ _id: member._id, active: true }, { active: false, leftAt: now, leftReason: "out_of_scope" });
    changed.removed.push(userId);
  }
  return changed;
}

// إنشاء/مزامنة غرفة الحلقة أو مجموعة البرنامج (idempotent — لا تتكرر الغرفة أبدًا)
async function syncHalaqaRoom(halaqaOrId) {
  // ObjectId نفسه له خاصية _id، لذلك نفحص وجود حقول المستند فعلًا
  const isDoc = halaqaOrId && typeof halaqaOrId === "object" && "teacher" in halaqaOrId && "name" in halaqaOrId;
  const halaqa = isDoc ? halaqaOrId : await Halaqa.findById(halaqaOrId).lean();
  if (!halaqa) return null;
  // مجموعة البرنامج: اسم الغرفة "البرنامج — المجموعة"، وتُغلق عند توقف المجموعة أو اكتمال البرنامج
  let title = halaqa.name;
  let open = halaqa.active;
  if (halaqa.program) {
    const program = await Program.findById(halaqa.program).select("name status").lean();
    title = program ? `${program.name} — ${halaqa.name}` : halaqa.name;
    open = halaqa.active && program?.status !== "completed";
  }
  let conversation;
  try {
    conversation = await Conversation.findOneAndUpdate(
      { type: "halaqa", halaqa: halaqa._id },
      { $setOnInsert: { type: "halaqa", halaqa: halaqa._id, program: halaqa.program || null, title, status: open ? "active" : "closed", statusReason: open ? null : "halaqa_inactive" } },
      { upsert: true, returnDocument: "after" },
    );
  } catch (error) {
    if (!isDup(error)) throw error;
    conversation = await Conversation.findOne({ type: "halaqa", halaqa: halaqa._id });
  }
  const set = {};
  if (conversation.title !== title) set.title = title;
  // إغلاق الحلقة/المجموعة يغلق الغرفة (قراءة فقط)، وإعادة تفعيلها تعيد فتح ما أُغلق بسببها فقط
  if (!open && conversation.status !== "closed") Object.assign(set, { status: "closed", statusReason: "halaqa_inactive" });
  if (open && conversation.status === "closed" && conversation.statusReason === "halaqa_inactive") Object.assign(set, { status: "active", statusReason: null });
  if (Object.keys(set).length) {
    conversation = await Conversation.findByIdAndUpdate(conversation._id, set, { returnDocument: "after" });
  }
  const desired = await desiredHalaqaMembers(halaqa);
  const changed = await applyMembership(conversation, desired);
  return { conversation, changed };
}

// غرف الإدارة الافتراضية: كل الإدارة + كل المعلمين (أو المشرفين) النشطين
async function syncStaffRoom(type) {
  let conversation;
  try {
    conversation = await Conversation.findOneAndUpdate(
      { type, autoMembers: true },
      { $setOnInsert: { type, autoMembers: true, title: STAFF_ROOM_TITLES[type], status: "active" } },
      { upsert: true, returnDocument: "after" },
    );
  } catch (error) {
    if (!isDup(error)) throw error;
    conversation = await Conversation.findOne({ type, autoMembers: true });
  }
  const roles = ROOM_ROLES[type];
  const users = await User.find({ role: { $in: roles }, active: true }).select("_id role").lean();
  const changed = await applyMembership(conversation, new Map(users.map((u) => [sid(u._id), u.role])));
  return { conversation, changed };
}

// مزامنة كل ما يخص المستخدم قبل عرض قائمته (يشمل الغرف التي خرج من نطاقها ليُغلق وصوله)
let lastFullSync = 0;
// آخر مزامنة لكل غرفة حلقة: الغرف اللي المستخدم عضو فيها أصلًا مابتتزامنش تاني لو اتزامنت من أقل من ROOM_SYNC_MS
// (فتح المحادثة نفسها بيزامنها دايمًا في accessConversation)
const ROOM_SYNC_MS = 30 * 1000;
const roomSyncedAt = new Map();
async function syncRoomsFor(ids, memberHalaqas) {
  const now = Date.now();
  const due = [...ids].filter((id) => !memberHalaqas.has(id) || now - (roomSyncedAt.get(id) || 0) > ROOM_SYNC_MS);
  for (let i = 0; i < due.length; i += 4) {
    await Promise.all(due.slice(i, i + 4).map(async (id) => { await syncHalaqaRoom(id); roomSyncedAt.set(id, Date.now()); }));
  }
}
async function syncForUser(user) {
  const halaqaIds = new Set();
  if (user.role === "parent") {
    const kids = await Student.find({ parent: user._id, active: true }).select("_id halaqa").lean();
    kids.filter((k) => k.halaqa).forEach((k) => halaqaIds.add(sid(k.halaqa)));
    (await Enrollment.distinct("group", { student: { $in: kids.map((k) => k._id) }, status: "enrolled", group: { $ne: null } })).forEach((id) => halaqaIds.add(sid(id)));
  } else if (user.role === "teacher" || user.role === "supervisor") {
    (await Halaqa.distinct("_id", { [user.role]: user._id })).forEach((id) => halaqaIds.add(sid(id)));
    if (user.role === "supervisor") {
      const programs = await Program.distinct("_id", { supervisors: user._id });
      (await Halaqa.distinct("_id", { program: { $in: programs } })).forEach((id) => halaqaIds.add(sid(id)));
    }
  } else if (user.role === "admin" && Date.now() - lastFullSync > 60 * 1000) {
    lastFullSync = Date.now();
    (await Halaqa.distinct("_id", {})).forEach((id) => halaqaIds.add(sid(id)));
  }
  const memberRooms = await Member.find({ user: user._id, active: true }).select("conversation").lean();
  const rooms = await Conversation.find({ _id: { $in: memberRooms.map((m) => m.conversation) }, type: "halaqa" }).select("halaqa").lean();
  const memberHalaqas = new Set(rooms.map((room) => sid(room.halaqa)));
  rooms.forEach((room) => halaqaIds.add(sid(room.halaqa)));
  await syncRoomsFor(halaqaIds, memberHalaqas);
  if (user.role === "admin" || user.role === "teacher") await syncStaffRoom("admin_teachers");
  if (user.role === "admin" || user.role === "supervisor") await syncStaffRoom("admin_supervisors");
}

// ===== الوصول =====

// يرجع المحادثة والعضوية النشطة أو 404 (لا نكشف وجود محادثة لا تخص المستخدم)
async function accessConversation(user, conversationId) {
  assertChatRole(user);
  if (!mongoose.isValidObjectId(conversationId)) throw new AppError("المحادثة غير موجودة", 404);
  let conversation = await Conversation.findById(conversationId);
  if (!conversation) throw new AppError("المحادثة غير موجودة", 404);
  if (conversation.type === "halaqa") conversation = (await syncHalaqaRoom(conversation.halaqa))?.conversation || conversation;
  else if (conversation.autoMembers) conversation = (await syncStaffRoom(conversation.type)).conversation;
  const membership = await Member.findOne({ conversation: conversation._id, user: user._id, active: true });
  if (!membership) throw new AppError("المحادثة غير موجودة", 404);
  return { conversation, membership };
}

// هل يستطيع الإرسال الآن؟ (الغرفة الموقوفة/المغلقة والمحادثة الخاصة التي انتهت علاقتها: قراءة فقط)
async function sendState(user, conversation) {
  if (conversation.status === "paused") return { canSend: false, reason: "الغرفة موقوفة مؤقتًا من الإدارة" };
  if (conversation.status === "closed") {
    const scope = conversation.program ? "المجموعة أو البرنامج متوقف" : "الحلقة متوقفة";
    return { canSend: false, reason: conversation.statusReason === "halaqa_inactive" ? `الغرفة مغلقة لأن ${scope}` : "الغرفة مغلقة" };
  }
  if (conversation.status === "archived") return { canSend: false, reason: "الغرفة مؤرشفة" };
  if (conversation.type === "direct") {
    const other = await Member.findOne({ conversation: conversation._id, user: { $ne: user._id }, active: true }).select("user").lean();
    const otherUser = other && await User.findById(other.user).select("role active name").lean();
    if (!otherUser || !(await canDirect(user, otherUser))) return { canSend: false, reason: "لم يعد التواصل مع هذا الشخص متاحًا. المحادثة محفوظة للاطلاع فقط." };
  }
  return { canSend: true, reason: null };
}

// مزامنة كل غرف مجموعات برنامج (بعد تغيير التسجيل أو المجموعات أو حالة البرنامج)
async function syncProgramRooms(programId) {
  const groups = await Halaqa.find({ program: programId }).lean();
  const changed = [];
  for (const group of groups) {
    const result = await syncHalaqaRoom(group);
    if (result) changed.push(result);
  }
  return changed;
}

module.exports = {
  CHAT_ROLES, syncProgramRooms, ROOM_ROLES, ROLE_LABELS, STAFF_ROOM_TITLES,
  assertChatRole, canDirect, contactsFor, directKey, parentSupervisorIds,
  syncHalaqaRoom, syncStaffRoom, syncForUser, accessConversation, sendState,
};
