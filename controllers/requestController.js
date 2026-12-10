// مركز التواصل: طلبات أولياء الأمور والردود.
// - ولي الأمر يرى طلباته فقط، وبدون الملاحظات الداخلية أو أسماء الموظفين.
// - الإدارة ترى الكل. المشرف يرى الطلبات التعليمية لطلاب حلقاته الحالية + ما أُسند له فقط.
// - الرسائل لا تُعدل ولا تُحذف، والطلبات لا تُحذف. كل تغيير حالة/إسناد يُحفظ في history.
const ParentRequest = require("../models/requestModel");
const RequestMessage = require("../models/requestMessageModel");
const Student = require("../models/studentModel");
const User = require("../models/userModel");
const Halaqa = require("../models/halaqaModel");
const { nextSequence } = require("../models/counterModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { assertObjectId } = require("../utils/validation");
const { escapeRegex, convertDigits } = require("../utils/accounts");
const { notify, clip } = require("../utils/notify");
const { scopedHalaqaIds } = require("../utils/scope");

const { REQUEST_TYPES, REQUEST_STATUSES, EDUCATIONAL_TYPES } = ParentRequest;
const TYPE_LABELS = {
  inquiry: "استفسار", complaint: "شكوى", suggestion: "مقترح", contact: "طلب تواصل",
  student_issue: "مشكلة تخص الطالب", admin_other: "طلب إداري آخر",
};
const PARENT_STATUS_LABELS = {
  new: "جديد", in_review: "قيد المراجعة", awaiting_parent: "بانتظار ردك", answered: "تم الرد", resolved: "تم الحل", closed: "مغلق",
};
const OPEN_STATUSES = ["new", "in_review", "awaiting_parent", "answered"];
// حالات ينتظر فيها ولي الأمر ردًا من المركز
const WAITING_STATUSES = ["new", "in_review"];
const OVERDUE_HOURS = 48;
const STAFF_REPLY_STATUSES = ["answered", "awaiting_parent", "resolved", "in_review"];
const MESSAGES_PAGE = 30;

const isStaff = (user) => user.role === "admin" || user.role === "supervisor";
const actor = (user) => ({ at: new Date(), by: user._id, byName: user.name, byRole: user.role });
const overdueCutoff = () => new Date(Date.now() - OVERDUE_HOURS * 3600 * 1000);
const isOverdue = (request) => Boolean(request.waitingSince && WAITING_STATUSES.includes(request.status)
  && new Date(request.waitingSince) <= overdueCutoff());

function parseText(value, { max, label }) {
  if (typeof value !== "string" || !value.trim()) throw new AppError(`${label} مطلوب`, 400);
  const text = value.trim();
  if (text.length > max) throw new AppError(`${label} أطول من المسموح (${max} حرف)`, 400);
  return text;
}

// ===== النطاق =====
async function scopeFilter(user) {
  if (user.role === "admin") return {};
  if (user.role === "parent") return { parent: user._id };
  if (user.role === "supervisor") {
    const halaqas = await scopedHalaqaIds(user);
    const students = halaqas.length ? await Student.find({ halaqa: { $in: halaqas } }).distinct("_id") : [];
    return { $or: [{ assignee: user._id }, { type: { $in: EDUCATIONAL_TYPES }, student: { $in: students } }] };
  }
  throw new AppError("ليس لديك صلاحية", 403);
}

const POPULATE = [
  { path: "student", select: "fullName" },
  { path: "parent", select: "name phone" },
  { path: "assignee", select: "name role" },
];

async function loadRequest(user, id) {
  const request = await ParentRequest.findOne({ $and: [{ _id: assertObjectId(id, "الطلب غير موجود") }, await scopeFilter(user)] })
    .populate(POPULATE);
  if (!request) throw new AppError("الطلب غير موجود أو ليس لديك صلاحية", 404);
  return request;
}

// ===== العرض =====
const studentRef = (student) => (student && student.fullName ? { id: student._id, name: student.fullName } : null);

function parentView(request) {
  return {
    id: request._id,
    number: request.number,
    type: request.type,
    subject: request.subject,
    status: request.status,
    student: studentRef(request.student),
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
    lastReply: request.lastReplyAt ? { at: request.lastReplyAt, preview: request.lastReplyPreview } : null,
  };
}

function staffView(request, user) {
  return {
    ...parentView(request),
    parent: request.parent?.name
      ? { id: request.parent._id, name: request.parent.name, ...(user.role === "admin" ? { phone: request.parent.phone } : {}) }
      : null,
    assignee: request.assignee?.name ? { id: request.assignee._id, name: request.assignee.name } : null,
    lastMessageAt: request.lastMessageAt || null,
    lastMessageBy: request.lastMessageBy || null,
    waitingSince: request.waitingSince || null,
    overdue: isOverdue(request),
    closedAt: request.closedAt || null,
    reopenCount: request.reopenCount || 0,
  };
}

const viewFor = (user) => (isStaff(user) ? (request) => staffView(request, user) : parentView);

function messageView(message, user) {
  const fromParent = message.authorRole === "parent";
  if (!isStaff(user)) {
    return { id: message._id, body: message.body, from: fromParent ? "parent" : "center", author: fromParent ? "أنت" : "إدارة المركز", createdAt: message.createdAt };
  }
  return {
    id: message._id, body: message.body, internal: Boolean(message.internal), from: fromParent ? "parent" : "center",
    author: message.authorName, authorRole: message.authorRole, createdAt: message.createdAt,
  };
}

async function messagesPage(request, user, before) {
  const filter = { request: request._id };
  // ولي الأمر لا يستلم الملاحظات الداخلية من قاعدة البيانات أصلًا
  if (!isStaff(user)) filter.internal = false;
  if (before) filter._id = { $lt: assertObjectId(before) };
  const rows = await RequestMessage.find(filter).sort({ _id: -1 }).limit(MESSAGES_PAGE + 1).lean();
  return { items: rows.slice(0, MESSAGES_PAGE).reverse().map((row) => messageView(row, user)), hasMore: rows.length > MESSAGES_PAGE };
}

function historyFor(request, user) {
  const rows = request.history || [];
  if (isStaff(user)) return rows.map((row) => ({ at: row.at, action: row.action, from: row.from || null, to: row.to || null, by: row.byName || null, byRole: row.byRole || null }));
  // ولي الأمر: تغيّرات الحالة فقط، بدون أسماء الموظفين أو الإسناد
  return rows.filter((row) => row.action !== "assign" && (row.action === "created" || (row.from && row.to && row.from !== row.to)))
    .map((row) => ({ at: row.at, action: row.action, from: row.from || null, to: row.to || null }));
}

// ===== الإشعارات =====
const requestLink = (request) => `/dashboard/requests/${request._id}`;

async function staffRecipients(request, student) {
  if (request.assignee) return [request.assignee._id || request.assignee];
  const admins = await User.find({ role: "admin", active: true }).select("_id").lean();
  const ids = admins.map((admin) => admin._id);
  if (EDUCATIONAL_TYPES.includes(request.type) && student?.halaqa) {
    const halaqa = await Halaqa.findById(student.halaqa).select("supervisor").lean();
    if (halaqa?.supervisor) ids.push(halaqa.supervisor);
  }
  return ids;
}

const parentId = (request) => request.parent?._id || request.parent;

// ===== Endpoints =====

// POST /api/requests (ولي الأمر) { type, student?, subject, body, clientKey? }
exports.createRequest = catchAsync(async (req, res) => {
  const body = req.body || {};
  if (!REQUEST_TYPES.includes(body.type)) throw new AppError("اختر نوع الطلب", 400);
  const subject = parseText(body.subject, { max: 120, label: "عنوان الطلب" });
  const text = parseText(body.body, { max: 2000, label: "تفاصيل الطلب" });
  let student = null;
  if (body.student) {
    student = await Student.findOne({ _id: assertObjectId(body.student, "الابن غير صحيح"), parent: req.user._id, active: true })
      .select("fullName halaqa").lean();
    if (!student) throw new AppError("الابن غير مرتبط بحسابك", 404);
  }
  if (body.type === "student_issue" && !student) throw new AppError("اختر الابن المعني بالمشكلة", 400);
  const clientKey = typeof body.clientKey === "string" && /^[\w-]{8,64}$/.test(body.clientKey) ? body.clientKey : undefined;

  const existing = async () => (clientKey ? ParentRequest.findOne({ parent: req.user._id, clientKey }).populate(POPULATE) : null);
  const duplicate = await existing();
  if (duplicate) return res.json({ success: true, duplicate: true, message: "تم إرسال هذا الطلب بالفعل", data: parentView(duplicate) });

  const now = new Date();
  let request;
  try {
    request = await ParentRequest.create({
      number: await nextSequence("request"),
      parent: req.user._id,
      student: student?._id || null,
      type: body.type,
      subject,
      clientKey,
      lastMessageAt: now,
      lastMessageBy: "parent",
      waitingSince: now,
      history: [{ ...actor(req.user), action: "created", to: "new" }],
    });
  } catch (error) {
    if (error.code === 11000 && clientKey) {
      const again = await existing();
      if (again) return res.json({ success: true, duplicate: true, message: "تم إرسال هذا الطلب بالفعل", data: parentView(again) });
    }
    throw error;
  }
  await RequestMessage.create({ request: request._id, author: req.user._id, authorName: req.user.name, authorRole: "parent", body: text });

  const recipients = await staffRecipients(request, student);
  await notify(recipients.map((user) => ({
    user, type: "request_new", key: `request_new:${request._id}`,
    title: `طلب جديد #${request.number}: ${TYPE_LABELS[request.type]}`, body: subject, link: requestLink(request), push: { complaint: request.type === "complaint" },
  })));

  await request.populate(POPULATE);
  res.status(201).json({ success: true, message: `تم إرسال طلبك برقم #${request.number}`, data: parentView(request) });
});

// GET /api/requests?view&status&type&student&assignee&q&sort&page
exports.listRequests = catchAsync(async (req, res) => {
  const { query, user } = req;
  const base = await scopeFilter(user);
  const and = [base];
  if (REQUEST_STATUSES.includes(query.status)) and.push({ status: query.status });
  if (REQUEST_TYPES.includes(query.type)) and.push({ type: query.type });
  if (query.student) and.push({ student: assertObjectId(query.student, "الابن غير صحيح") });

  const views = {
    new: { status: "new" },
    open: { status: { $in: OPEN_STATUSES } },
    overdue: { status: { $in: WAITING_STATUSES }, waitingSince: { $lte: overdueCutoff() } },
    mine: { assignee: user._id },
    done: { status: { $in: ["resolved", "closed"] } },
  };
  if (views[query.view] && (isStaff(user) || ["open", "done"].includes(query.view))) and.push(views[query.view]);

  if (isStaff(user)) {
    if (user.role === "admin" && query.assignee) and.push({ assignee: query.assignee === "none" ? null : assertObjectId(query.assignee) });
    const keyword = typeof query.q === "string" ? convertDigits(query.q.trim()).replace(/^#/, "").slice(0, 60) : "";
    if (keyword) {
      if (/^\d+$/.test(keyword)) and.push({ number: Number(keyword) });
      else {
        const regex = new RegExp(escapeRegex(keyword), "i");
        const [parents, students] = await Promise.all([
          User.find({ role: "parent", name: regex }).select("_id").limit(200).lean(),
          Student.find({ fullName: regex }).select("_id").limit(200).lean(),
        ]);
        and.push({ $or: [{ subject: regex }, { parent: { $in: parents.map((p) => p._id) } }, { student: { $in: students.map((s) => s._id) } }] });
      }
    }
  }

  const sort = query.sort === "created" ? { createdAt: -1 } : query.sort === "waiting" ? { waitingSince: 1, createdAt: 1 } : { updatedAt: -1 };
  const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 20, 1), 50);
  const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
  const filter = { $and: and };
  const [total, rows] = await Promise.all([
    ParentRequest.countDocuments(filter),
    ParentRequest.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).select("-history -clientKey").populate(POPULATE),
  ]);

  let counts;
  if (isStaff(user)) {
    const [fresh, open, overdue, mine] = await Promise.all(["new", "open", "overdue", "mine"].map((key) => ParentRequest.countDocuments({ $and: [base, views[key]] })));
    counts = { new: fresh, open, overdue, mine };
  } else {
    const [open, awaiting] = await Promise.all([
      ParentRequest.countDocuments({ ...base, status: { $in: OPEN_STATUSES } }),
      ParentRequest.countDocuments({ ...base, status: "awaiting_parent" }),
    ]);
    counts = { open, awaiting };
  }
  res.json({ success: true, results: rows.length, total, page, pages: Math.max(Math.ceil(total / limit), 1), counts, data: rows.map(viewFor(user)) });
});

// GET /api/requests/:id
exports.getRequest = catchAsync(async (req, res) => {
  const request = await loadRequest(req.user, req.params.id);
  res.json({
    success: true,
    data: {
      request: viewFor(req.user)(request),
      messages: await messagesPage(request, req.user),
      history: historyFor(request, req.user),
      permissions: isStaff(req.user)
        ? { reply: true, internal: true, status: true, assign: req.user.role === "admin", close: req.user.role === "admin" }
        : { reply: request.status !== "closed" },
    },
  });
});

// GET /api/requests/:id/messages?before=<messageId> — رسائل أقدم
exports.getMessages = catchAsync(async (req, res) => {
  const request = await loadRequest(req.user, req.params.id);
  res.json({ success: true, data: await messagesPage(request, req.user, req.query.before) });
});

// POST /api/requests/:id/messages { body, internal?, status? }
exports.addMessage = catchAsync(async (req, res) => {
  const { user } = req;
  const request = await loadRequest(user, req.params.id);
  const body = req.body || {};
  const text = parseText(body.body, { max: 2000, label: "نص الرسالة" });
  const staff = isStaff(user);
  const internal = staff && body.internal === true;
  const now = new Date();

  if (request.status === "closed" && !internal) {
    throw new AppError(staff ? "الطلب مغلق. أعد فتحه أولًا للرد." : "هذا الطلب مغلق. يمكنك إنشاء طلب جديد إذا احتجت.", 409);
  }

  let update = null;
  let next = request.status;
  if (staff && !internal) {
    next = STAFF_REPLY_STATUSES.includes(body.status) ? body.status : "answered";
    update = {
      $set: { status: next, lastMessageAt: now, lastMessageBy: "staff", lastReplyAt: now, lastReplyPreview: clip(text, 160), waitingSince: null },
      $push: { history: { ...actor(user), action: "reply", from: request.status, to: next } },
    };
  } else if (!staff) {
    next = ["answered", "awaiting_parent", "resolved"].includes(request.status) ? "in_review" : request.status;
    update = {
      $set: { status: next, lastMessageAt: now, lastMessageBy: "parent", waitingSince: request.waitingSince || now },
      $push: { history: { ...actor(user), action: "parent_reply", from: request.status, to: next } },
    };
  }
  // تحديث الطلب بشرط ألا تكون حالته تغيرت من شخص آخر في نفس اللحظة
  if (update) {
    const updated = await ParentRequest.findOneAndUpdate({ _id: request._id, status: request.status }, update);
    if (!updated) throw new AppError("تم تحديث هذا الطلب للتو. حدّث الصفحة ثم أرسل مرة أخرى.", 409);
  }
  const message = await RequestMessage.create({
    request: request._id, author: user._id, authorName: user.name, authorRole: user.role, body: text, internal,
  });

  if (staff && !internal) {
    await notify([{
      user: parentId(request), type: "request_reply", key: `request_reply:${message._id}`,
      title: next === "awaiting_parent" ? `المركز يحتاج توضيحًا منك — طلب #${request.number}` : `رد جديد على طلبك #${request.number}`,
      body: clip(text, 250), link: requestLink(request), push: { complaint: request.type === "complaint" },
    }]);
  } else if (!staff) {
    const student = request.student?._id ? await Student.findById(request.student._id).select("halaqa").lean() : null;
    const recipients = await staffRecipients(request, student);
    await notify(recipients.map((recipient) => ({
      user: recipient, type: "request_parent_reply", key: `request_parent_reply:${message._id}`,
      title: `رد من ولي الأمر على الطلب #${request.number}`, body: clip(text, 200), link: requestLink(request), push: { complaint: request.type === "complaint" },
    })));
  }

  res.status(201).json({
    success: true,
    message: internal ? "تم حفظ الملاحظة الداخلية" : "تم إرسال الرد",
    data: { message: messageView(message.toObject(), user), status: next },
  });
});

// PATCH /api/requests/:id { status?, assignee?, expectedStatus? } — الموظفون
exports.updateRequest = catchAsync(async (req, res) => {
  const { user } = req;
  const request = await loadRequest(user, req.params.id);
  const body = req.body || {};
  const set = {};
  const history = [];

  if (body.status !== undefined) {
    if (body.status === "closed") throw new AppError("لإغلاق الطلب استخدم زر «إغلاق الطلب»", 400);
    if (!REQUEST_STATUSES.includes(body.status)) throw new AppError("حالة الطلب غير صحيحة", 400);
    if (request.status === "closed") throw new AppError("الطلب مغلق. أعد فتحه أولًا.", 409);
    if (body.status !== request.status) {
      set.status = body.status;
      if (body.status === "resolved") set.waitingSince = null;
      history.push({ ...actor(user), action: "status", from: request.status, to: body.status });
    }
  }
  let assignee = null;
  if (body.assignee !== undefined) {
    if (user.role !== "admin") throw new AppError("تعيين مسؤول المتابعة للإدارة فقط", 403);
    if (body.assignee) {
      assignee = await User.findOne({ _id: assertObjectId(body.assignee, "المسؤول غير صحيح"), role: { $in: ["admin", "supervisor"] }, active: true }).select("name");
      if (!assignee) throw new AppError("المسؤول غير صحيح أو غير نشط", 400);
    }
    if (String(assignee?._id || "") !== String(request.assignee?._id || "")) {
      set.assignee = assignee?._id || null;
      history.push({ ...actor(user), action: "assign", from: request.assignee?.name || null, to: assignee?.name || null });
    }
  }
  if (!history.length) {
    return res.json({ success: true, message: "لا توجد تغييرات", data: staffView(request, user) });
  }
  const expected = REQUEST_STATUSES.includes(body.expectedStatus) ? body.expectedStatus : request.status;
  const updated = await ParentRequest.findOneAndUpdate(
    { _id: request._id, status: expected },
    { $set: set, $push: { history: { $each: history } } },
    { new: true },
  ).populate(POPULATE);
  if (!updated) throw new AppError("تم تحديث هذا الطلب من شخص آخر. حدّث الصفحة وحاول مرة أخرى.", 409);

  const entries = [];
  if (set.status) {
    entries.push({
      user: parentId(updated), type: "request_status", key: `request_status:${updated._id}:${updated.history.length}`,
      title: `تحديث على طلبك #${updated.number}`, body: `الحالة الآن: ${PARENT_STATUS_LABELS[set.status]}`, link: requestLink(updated), push: { complaint: updated.type === "complaint" },
    });
  }
  if (assignee && String(assignee._id) !== String(user._id)) {
    entries.push({
      user: assignee._id, type: "request_new", key: `request_assign:${updated._id}:${updated.history.length}`,
      title: `أُسند إليك الطلب #${updated.number}`, body: updated.subject, link: requestLink(updated), push: { complaint: updated.type === "complaint" },
    });
  }
  await notify(entries);
  res.json({ success: true, message: "تم تحديث الطلب", data: staffView(updated, user) });
});

async function transition(req, res, { from, to, action, set, message, inc }) {
  const request = await loadRequest(req.user, req.params.id);
  const filter = { _id: request._id, ...from };
  const updated = await ParentRequest.findOneAndUpdate(
    filter,
    { $set: { status: to, ...set }, ...(inc ? { $inc: inc } : {}), $push: { history: { ...actor(req.user), action, from: request.status, to } } },
    { new: true },
  ).populate(POPULATE);
  if (!updated) throw new AppError(action === "close" ? "الطلب مغلق بالفعل" : "الطلب ليس مغلقًا", 409);
  await notify([{
    user: parentId(updated), type: "request_status", key: `request_status:${updated._id}:${updated.history.length}`,
    title: `تحديث على طلبك #${updated.number}`, body: `الحالة الآن: ${PARENT_STATUS_LABELS[to]}`, link: requestLink(updated), push: { complaint: updated.type === "complaint" },
  }]);
  res.json({ success: true, message, data: staffView(updated, req.user) });
}

// POST /api/requests/:id/close — الإدارة (إجراء صريح منفصل عن تغيير الحالة)
exports.closeRequest = catchAsync((req, res) => transition(req, res, {
  from: { status: { $ne: "closed" } }, to: "closed", action: "close", set: { closedAt: new Date(), waitingSince: null }, message: "تم إغلاق الطلب",
}));

// POST /api/requests/:id/reopen — الإدارة (التاريخ يبقى محفوظًا)
exports.reopenRequest = catchAsync((req, res) => transition(req, res, {
  from: { status: "closed" }, to: "in_review", action: "reopen", set: { closedAt: null }, inc: { reopenCount: 1 }, message: "تمت إعادة فتح الطلب",
}));

// GET /api/requests/assignees — من يمكن إسناد الطلبات له (الإدارة)
exports.listAssignees = catchAsync(async (req, res) => {
  const users = await User.find({ role: { $in: ["admin", "supervisor"] }, active: true }).select("name role").sort("name").lean();
  res.json({ success: true, data: users.map((item) => ({ id: item._id, name: item.name, role: item.role })) });
});

module.exports.helpers = { scopeFilter, parentView, OPEN_STATUSES, OVERDUE_HOURS, WAITING_STATUSES, overdueCutoff };
