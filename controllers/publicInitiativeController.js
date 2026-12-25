// المبادرات المفتوحة للجميع: أي زائر يشارك من الموقع بدون حساب ويسجل يومه.
// العامة ترى أعدادًا مجمعة فقط؛ أسماء المشاركين للإدارة.
const crypto = require("crypto");
const SiteContent = require("../models/siteContentModel");
const Guest = require("../models/initiativeGuestModel");
const { Initiative } = require("../models/initiativeModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const clock = require("../utils/clock");
const L = require("../utils/initiatives");
const { normalizePhone, isEgyptianPhone } = require("../utils/accounts");
const { assertObjectId } = require("../utils/validation");
const { overLimit } = require("../utils/publicLimit");

const MAX_GUESTS = 20000;
const hash = (token) => crypto.createHash("sha256").update(token).digest("hex");
const NOT_FOUND = "المبادرة غير متاحة";

// المبادرة لازم تكون منشورة في الموقع ومفتوحة للجميع
async function openInitiative(id) {
  const _id = assertObjectId(id, NOT_FOUND);
  const [content, initiative] = await Promise.all([
    SiteContent.findOne({ key: "main" }).select("initiatives").lean(),
    Initiative.findOne({ _id, publicJoin: true, status: { $in: ["active", "ended"] } }).lean(),
  ]);
  const item = content?.initiatives?.visible && (content.initiatives.items || []).find((i) => i.published && String(i.initiative) === _id);
  if (!item || !initiative) throw new AppError(NOT_FOUND, 404);
  return { initiative, item };
}

async function guestOf(initiative, token) {
  if (typeof token !== "string" || !/^[a-f\d]{48}$/.test(token)) return null;
  return Guest.findOne({ initiative: initiative._id, tokenHash: hash(token) }).lean();
}

const meView = (initiative, guest) => {
  if (!guest) return null;
  const { day } = L.localParts(clock.now(), initiative.timezone);
  const score = L.scoreDays(guest.days || [], initiative.points);
  return {
    name: guest.name, days: guest.days || [], total: score.days, points: score.points, longestStreak: score.longestStreak,
    streak: L.currentStreak(guest.days || [], L.addDays(day, -1), day), doneToday: (guest.days || []).includes(day),
  };
};

async function view(initiative, item, guest) {
  const { day } = L.localParts(clock.now(), initiative.timezone);
  const [participants, today] = await Promise.all([
    Guest.countDocuments({ initiative: initiative._id }),
    Guest.countDocuments({ initiative: initiative._id, days: day }),
  ]);
  return {
    id: initiative._id, name: initiative.name, description: initiative.description || item.summary || "", preset: initiative.preset,
    startDay: initiative.startDay, endDay: initiative.endDay, status: initiative.status,
    windowState: L.windowState(initiative, clock.now()), participants, today, me: meView(initiative, guest),
  };
}

const tokenIn = (req) => req.get("x-participant-token");

// GET /api/site/initiatives/:id
exports.get = catchAsync(async (req, res) => {
  const { initiative, item } = await openInitiative(req.params.id);
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await view(initiative, item, await guestOf(initiative, tokenIn(req))) });
});

// POST /api/site/initiatives/:id/join { name, phone? }
exports.join = catchAsync(async (req, res) => {
  const body = req.body || {};
  if (typeof body.website === "string" && body.website.trim()) throw new AppError(NOT_FOUND, 404); // حقل الفخ
  const { initiative, item } = await openInitiative(req.params.id);
  const state = L.windowState(initiative, clock.now());
  if (["ended", "inactive"].includes(state.state)) throw new AppError("انتهت هذه المبادرة", 400);
  const existing = await guestOf(initiative, tokenIn(req));
  if (existing) return res.json({ success: true, message: "أنت مشارك بالفعل", data: await view(initiative, item, existing) });
  const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
  if (name.length < 2 || name.length > 60) throw new AppError("اكتب اسمك (من حرفين إلى 60 حرفًا)", 400);
  let phone;
  if (body.phone) {
    phone = normalizePhone(String(body.phone).slice(0, 32));
    if (!isEgyptianPhone(phone)) throw new AppError("رقم الهاتف غير صحيح. اكتبه مثل 01012345678 أو اتركه فارغًا", 400);
  }
  if (overLimit(`guest:join:${req.ip}`, 10, 60 * 60 * 1000)) throw new AppError("محاولات كثيرة. حاول مرة أخرى بعد ساعة", 429);
  if ((await Guest.countDocuments({ initiative: initiative._id })) >= MAX_GUESTS) throw new AppError("اكتمل عدد المشاركين", 409);
  const token = crypto.randomBytes(24).toString("hex");
  const guest = await Guest.create({ initiative: initiative._id, name, phone, tokenHash: hash(token) });
  res.status(201).json({ success: true, message: "تم تسجيل مشاركتك", data: { ...(await view(initiative, item, guest.toObject())), token } });
});

// POST /api/site/initiatives/:id/checkin — مرة واحدة كل يوم بتوقيت المبادرة
exports.checkin = catchAsync(async (req, res) => {
  const { initiative, item } = await openInitiative(req.params.id);
  const guest = await guestOf(initiative, tokenIn(req));
  if (!guest) throw new AppError("سجّل مشاركتك في المبادرة أولًا", 403, "GUEST_REQUIRED");
  if (overLimit(`guest:day:${guest._id}`, 30, 60 * 60 * 1000)) throw new AppError("محاولات كثيرة. انتظر قليلًا", 429);
  const state = L.windowState(initiative, clock.now());
  if (!state.open) {
    const text = {
      not_started: "المبادرة لم تبدأ بعد", ended: "انتهت المبادرة", inactive: "المبادرة غير مفعلة حاليًا",
      before_window: `التسجيل يبدأ اليوم الساعة ${state.opensAt}`, closed_today: `انتهى وقت التسجيل اليوم (حتى ${state.closesAt}). نلتقي غدًا بإذن الله`,
    };
    throw new AppError(text[state.state] || "التسجيل مغلق", 400, "WINDOW_CLOSED");
  }
  const updated = await Guest.findOneAndUpdate({ _id: guest._id }, { $addToSet: { days: state.day } }, { returnDocument: "after" }).lean();
  res.json({ success: true, message: "تقبل الله منك، تم تسجيل اليوم", data: await view(initiative, item, updated) });
});

// GET /api/initiatives/:id/guests?page= (الإدارة)
exports.list = catchAsync(async (req, res) => {
  const initiative = assertObjectId(req.params.id, "المبادرة غير موجودة");
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = 50;
  const [rows, total] = await Promise.all([
    Guest.find({ initiative }).sort("-createdAt").skip((page - 1) * limit).limit(limit).lean(),
    Guest.countDocuments({ initiative }),
  ]);
  res.json({
    success: true, total, page, pages: Math.ceil(total / limit) || 1,
    data: rows.map((g) => ({ id: g._id, name: g.name, phone: g.phone || "", days: (g.days || []).length, lastDay: [...(g.days || [])].sort().at(-1) || null, joinedAt: g.createdAt })),
  });
});

// DELETE /api/initiatives/:id/guests/:guestId — حذف بيانات مشارك (إساءة أو بطلب منه)
exports.remove = catchAsync(async (req, res) => {
  const result = await Guest.deleteOne({ _id: assertObjectId(req.params.guestId, "المشارك غير موجود"), initiative: assertObjectId(req.params.id, "المبادرة غير موجودة") });
  if (!result.deletedCount) throw new AppError("المشارك غير موجود", 404);
  await require("../utils/audit").record(req.user, { action: "initiative.guest_remove", entity: { type: "initiative", id: req.params.id, label: "مبادرة" }, summary: "حذف مشارك من مبادرة مفتوحة للجميع" });
  res.json({ success: true, message: "تم حذف المشارك" });
});
