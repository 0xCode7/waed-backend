// رسائل الزوار للمركز: إرسال عام بحدود، وقراءة ومتابعة للإدارة أو صلاحية site_content.
const ContactMessage = require("../models/contactMessageModel");
const User = require("../models/userModel");
const { nextSequence } = require("../models/counterModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const audit = require("../utils/audit");
const { notify } = require("../utils/notify");
const { parsePhone, assertObjectId } = require("../utils/validation");
const { overLimit } = require("../utils/publicLimit");

const HOUR = 60 * 60 * 1000;
const RECEIVED = "وصلت رسالتك، وسيتواصل معك المركز على رقمك";
const text = (value) => (typeof value === "string" ? value.trim() : "");
const view = (m) => ({
  _id: m._id, number: m.number, name: m.name, phone: m.phone, message: m.message, status: m.status,
  handledByName: m.handledByName || null, handledAt: m.handledAt || null, createdAt: m.createdAt,
});

// POST /api/site/contact-messages (عام)
exports.create = catchAsync(async (req, res) => {
  const body = req.body || {};
  // honeypot: حقل مخفي لا يملؤه إلا البرامج الآلية
  if (text(body.website)) return res.status(201).json({ success: true, message: RECEIVED, data: { number: null } });
  const name = text(body.name).replace(/\s+/g, " ");
  if (name.length < 3 || name.length > 80) throw new AppError("اكتب اسمك (من 3 إلى 80 حرفًا)", 400);
  const phone = parsePhone(body.phone, "رقم الهاتف غير صحيح. اكتب رقمًا مصريًا مثل 01012345678");
  const message = text(body.message);
  if (message.length < 5 || message.length > 1000) throw new AppError("اكتب رسالتك (من 5 إلى 1000 حرف)", 400);
  if (overLimit(`contact:ip:${req.ip}`, 5, HOUR)) throw new AppError("أرسلت رسائل كثيرة. حاول مرة أخرى بعد ساعة", 429);
  if (overLimit(`contact:phone:${phone}`, 5, 24 * HOUR)) throw new AppError("وصلتنا رسائلك، وسيتواصل معك المركز قريبًا", 429);

  // ضغطتان على زر الإرسال = رسالة واحدة
  const twin = await ContactMessage.findOne({ phone, message, createdAt: { $gt: new Date(Date.now() - HOUR) } }).select("number").lean();
  if (twin) return res.status(201).json({ success: true, message: RECEIVED, data: { number: twin.number } });
  const item = await ContactMessage.create({ number: await nextSequence("contactMessage"), name, phone, message });

  const recipients = await User.find({
    active: true,
    $or: [{ role: "admin" }, { role: { $in: ["teacher", "supervisor"] }, permissions: "site_content" }],
  }).select("_id").lean();
  // رقم الهاتف لا يظهر في نص الإشعار
  await notify(recipients.map((user) => ({
    user: user._id, type: "request_new", key: `contact_message:${item._id}`,
    title: `رسالة جديدة من ${name}`, body: message.slice(0, 120), link: "/dashboard/site/messages",
  })));
  res.status(201).json({ success: true, message: RECEIVED, data: { number: item.number } });
});

// GET /api/site/contact-messages?status=new|done&page=
exports.list = catchAsync(async (req, res) => {
  const filter = ["new", "done"].includes(req.query.status) ? { status: req.query.status } : {};
  const limit = 20;
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const [items, total, waiting] = await Promise.all([
    ContactMessage.find(filter).sort("-createdAt").skip((page - 1) * limit).limit(limit).lean(),
    ContactMessage.countDocuments(filter),
    ContactMessage.countDocuments({ status: "new" }),
  ]);
  res.json({ success: true, results: items.length, total, page, pages: Math.ceil(total / limit) || 1, waiting, data: items.map(view) });
});

// PATCH /api/site/contact-messages/:id { status }
exports.update = catchAsync(async (req, res) => {
  const item = await ContactMessage.findById(assertObjectId(req.params.id, "الرسالة غير موجودة"));
  if (!item) throw new AppError("الرسالة غير موجودة", 404);
  const status = req.body?.status;
  if (!["new", "done"].includes(status)) throw new AppError("حالة الرسالة غير صحيحة", 400);
  if (status !== item.status) {
    const from = item.status;
    const done = status === "done";
    item.set({ status, handledBy: done ? req.user._id : undefined, handledByName: done ? req.user.name : undefined, handledAt: done ? new Date() : undefined });
    await item.save();
    await audit.record(req.user, {
      action: "site.contact_message_update", entity: { type: "contact_message", id: item._id, label: `رسالة #${item.number}` },
      summary: done ? `تم الرد على رسالة #${item.number}` : `إعادة فتح رسالة #${item.number}`, changes: [{ field: "status", from, to: status }],
    });
  }
  res.json({ success: true, data: view(item) });
});
