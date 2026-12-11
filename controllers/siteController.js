// الموقع العام (بدون تسجيل دخول) + إدارة محتواه + طلبات الانضمام.
// العام يرى فقط: الأقسام الظاهرة، والبرامج/الأخبار المنشورة، وبحقول آمنة. لا بيانات أطفال أو طاقم.
const SiteContent = require("../models/siteContentModel");
const SiteMedia = require("../models/siteMediaModel");
const JoinRequest = require("../models/joinRequestModel");
const Program = require("../models/programModel");
const { Initiative } = require("../models/initiativeModel");
const User = require("../models/userModel");
const { nextSequence } = require("../models/counterModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const audit = require("../utils/audit");
const { notify } = require("../utils/notify");
const storage = require("../utils/chatStorage");
const { sniff } = require("../utils/fileType");
const { scanBuffer } = require("../utils/virusScan");
const { normalizePhone, isEgyptianPhone, escapeRegex } = require("../utils/accounts");
const { assertObjectId } = require("../utils/validation");

const MB = 1024 * 1024;
const IMAGE_MAX = 3 * MB;
const IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"];
const { JOIN_STATUSES } = JoinRequest;

// ===== حد بسيط للطلبات العامة (في الذاكرة) =====
const buckets = new Map();
function overLimit(key, max, windowMs, now = Date.now()) {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  bucket.count += 1;
  return bucket.count > max;
}
setInterval(() => {
  const now = Date.now();
  buckets.forEach((bucket, key) => { if (bucket.resetAt <= now) buckets.delete(key); });
}, 10 * 60 * 1000).unref();
exports.resetLimits = () => buckets.clear();

// ===== المحتوى =====
async function loadContent() {
  return (await SiteContent.findOne({ key: "main" })) || new SiteContent({ key: "main" });
}

const str = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const bool = (value, fallback = false) => (typeof value === "boolean" ? value : fallback);
const list = (value, max = 30) => (Array.isArray(value) ? value.slice(0, max) : []);
const optionalId = (value) => (typeof value === "string" && /^[a-f\d]{24}$/i.test(value) ? value : null);
const isDay = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const safeUrl = (value, max = 500) => {
  const url = str(value, max);
  return /^https:\/\/[^\s<>"']+$/i.test(url) ? url : "";
};

// تحويل جسم الطلب إلى محتوى آمن (أي حقل غير معروف يُتجاهل)
async function parseContent(body) {
  const b = body || {};
  const hero = b.hero || {};
  const about = b.about || {};
  const contact = b.contact || {};
  const socials = contact.socials || {};
  const out = {
    hero: { visible: bool(hero.visible, true), title: str(hero.title, 120), subtitle: str(hero.subtitle, 400), imageId: optionalId(hero.imageId) },
    about: { visible: bool(about.visible), text: str(about.text, 2000), vision: str(about.vision, 600), mission: str(about.mission, 600) },
    features: {
      visible: bool(b.features?.visible),
      items: list(b.features?.items).map((i) => ({ title: str(i?.title, 80), text: str(i?.text, 300) })).filter((i) => i.title),
    },
    programs: {
      visible: bool(b.programs?.visible),
      items: list(b.programs?.items, 60).map((i, index) => ({
        program: optionalId(i?.program), published: bool(i?.published), summary: str(i?.summary, 400),
        imageId: optionalId(i?.imageId), imageAlt: str(i?.imageAlt, 160),
        order: Number.isInteger(i?.order) && i.order >= 0 ? Math.min(i.order, 9999) : index,
      })).filter((i) => i.program),
    },
    initiatives: {
      visible: bool(b.initiatives?.visible),
      items: list(b.initiatives?.items, 60).map((i, index) => ({
        initiative: optionalId(i?.initiative), published: bool(i?.published), summary: str(i?.summary, 400),
        imageId: optionalId(i?.imageId), imageAlt: str(i?.imageAlt, 160),
        order: Number.isInteger(i?.order) && i.order >= 0 ? Math.min(i.order, 9999) : index,
      })).filter((i) => i.initiative),
    },
    news: {
      visible: bool(b.news?.visible),
      items: list(b.news?.items, 50).map((i) => ({
        ...(optionalId(i?._id) ? { _id: i._id } : {}),
        title: str(i?.title, 120), body: str(i?.body, 1500), day: isDay(i?.day) ? i.day : undefined,
        imageId: optionalId(i?.imageId), published: bool(i?.published),
      })).filter((i) => i.title),
    },
    faq: {
      visible: bool(b.faq?.visible),
      items: list(b.faq?.items, 40).map((i) => ({ q: str(i?.q, 200), a: str(i?.a, 1000) })).filter((i) => i.q && i.a),
    },
    contact: {
      visible: bool(contact.visible),
      phone: str(contact.phone, 32), whatsapp: str(contact.whatsapp, 32), email: str(contact.email, 120), address: str(contact.address, 300),
      mapUrl: safeUrl(contact.mapUrl),
      socials: { facebook: safeUrl(socials.facebook, 300), instagram: safeUrl(socials.instagram, 300), youtube: safeUrl(socials.youtube, 300), telegram: safeUrl(socials.telegram, 300) },
    },
    join: { enabled: bool(b.join?.enabled, true), intro: str(b.join?.intro, 500) },
  };
  if (out.contact.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.contact.email)) throw new AppError("البريد الإلكتروني غير صحيح", 400);
  // البرامج والصور يجب أن تكون موجودة فعلًا
  const programIds = [...new Set(out.programs.items.map((i) => i.program))];
  if (programIds.length && (await Program.countDocuments({ _id: { $in: programIds } })) !== programIds.length) {
    throw new AppError("أحد البرامج المختارة غير موجود", 400);
  }
  if (new Set(out.programs.items.map((i) => i.program)).size !== out.programs.items.length) throw new AppError("البرنامج مكرر في القائمة", 400);
  const initiativeIds = [...new Set(out.initiatives.items.map((i) => i.initiative))];
  if (initiativeIds.length && (await Initiative.countDocuments({ _id: { $in: initiativeIds } })) !== initiativeIds.length) {
    throw new AppError("إحدى المبادرات المختارة غير موجودة", 400);
  }
  if (new Set(out.initiatives.items.map((i) => i.initiative)).size !== out.initiatives.items.length) throw new AppError("المبادرة مكررة في القائمة", 400);
  const imageIds = [...new Set([out.hero.imageId, ...out.news.items.map((i) => i.imageId), ...out.programs.items.map((i) => i.imageId), ...out.initiatives.items.map((i) => i.imageId)].filter(Boolean))];
  if (imageIds.length && (await SiteMedia.countDocuments({ _id: { $in: imageIds } })) !== imageIds.length) {
    throw new AppError("إحدى الصور غير موجودة. أعد رفعها", 400);
  }
  return out;
}

const mediaUrl = (id) => (id ? `/site/media/${id}` : null);

// الصور المستخدمة في محتوى منشور فعليًا
function publishedImageIds(content) {
  const ids = [];
  if (content.hero?.visible && content.hero.imageId) ids.push(String(content.hero.imageId));
  if (content.news?.visible) (content.news.items || []).forEach((i) => { if (i.published && i.imageId) ids.push(String(i.imageId)); });
  if (content.programs?.visible) (content.programs.items || []).forEach((i) => { if (i.published && i.imageId) ids.push(String(i.imageId)); });
  if (content.initiatives?.visible) (content.initiatives.items || []).forEach((i) => { if (i.published && i.imageId) ids.push(String(i.imageId)); });
  return new Set(ids);
}

async function cleanImageIds(ids) {
  if (!ids.length) return new Set();
  return new Set((await SiteMedia.find({ _id: { $in: ids }, scanStatus: "clean" }).select("_id").lean()).map((m) => String(m._id)));
}

const isOpenForRegistration = (program) => program.status === "open" && Boolean(program.parentRegistration);

async function publicPayload() {
  const content = (await SiteContent.findOne({ key: "main" }).lean()) || new SiteContent({ key: "main" }).toObject();
  const clean = await cleanImageIds([...publishedImageIds(content)]);
  const image = (id) => (id && clean.has(String(id)) ? mediaUrl(id) : null);
  const data = {
    hero: content.hero?.visible ? { title: content.hero.title || "", subtitle: content.hero.subtitle || "", image: image(content.hero.imageId) } : null,
    about: null, features: [], programs: [], initiatives: [], news: [], faq: [], contact: null,
    join: { enabled: content.join?.enabled !== false, intro: content.join?.intro || "" },
  };
  if (content.about?.visible && (content.about.text || content.about.vision || content.about.mission)) {
    data.about = { text: content.about.text || "", vision: content.about.vision || "", mission: content.about.mission || "" };
  }
  if (content.features?.visible) data.features = (content.features.items || []).map((i) => ({ title: i.title, text: i.text || "" }));
  if (content.programs?.visible) {
    const items = (content.programs.items || []).filter((i) => i.published);
    const programs = await Program.find({ _id: { $in: items.map((i) => i.program) } })
      .select("name description audience deliveryMode startDate endDate status parentRegistration").lean();
    const byId = new Map(programs.map((p) => [String(p._id), p]));
    data.programs = items.sort((a, b) => (a.order || 0) - (b.order || 0)).map((i) => {
      const p = byId.get(String(i.program));
      if (!p) return null;
      return {
        id: p._id, name: p.name, summary: i.summary || p.description || "", audience: p.audience || "",
        deliveryMode: p.deliveryMode || "in_person", startDate: p.startDate || null, endDate: p.endDate || null,
        openForRegistration: isOpenForRegistration(p), image: image(i.imageId), imageAlt: i.imageAlt || p.name,
      };
    }).filter(Boolean);
  }
  if (content.initiatives?.visible) {
    const items = (content.initiatives.items || []).filter((i) => i.published);
    const initiatives = await Initiative.find({ _id: { $in: items.map((i) => i.initiative) } })
      .select("name description startDay endDay status").lean();
    const byId = new Map(initiatives.map((row) => [String(row._id), row]));
    data.initiatives = items.sort((a, b) => (a.order || 0) - (b.order || 0)).map((i) => {
      const row = byId.get(String(i.initiative));
      return row ? {
        id: row._id, name: row.name, summary: i.summary || row.description || "", startDay: row.startDay,
        endDay: row.endDay, status: row.status, image: image(i.imageId), imageAlt: i.imageAlt || row.name,
      } : null;
    }).filter(Boolean);
  }
  if (content.news?.visible) {
    data.news = (content.news.items || []).filter((i) => i.published)
      .sort((a, b) => String(b.day || "").localeCompare(String(a.day || "")))
      .map((i) => ({ id: i._id, title: i.title, body: i.body || "", day: i.day || null, image: image(i.imageId) }));
  }
  if (content.faq?.visible) data.faq = (content.faq.items || []).map((i) => ({ q: i.q, a: i.a }));
  if (content.contact?.visible) {
    const c = content.contact;
    const socials = Object.fromEntries(Object.entries(c.socials || {}).filter(([, v]) => v));
    data.contact = { phone: c.phone || "", whatsapp: c.whatsapp || "", email: c.email || "", address: c.address || "", mapUrl: c.mapUrl || "", socials };
  }
  return data;
}

// GET /api/site/public
exports.getPublic = catchAsync(async (req, res) => {
  res.set("Cache-Control", "public, max-age=60");
  res.json({ success: true, data: await publicPayload() });
});

// GET /api/site/media/:id — صورة منشورة وسليمة فقط
exports.getMedia = catchAsync(async (req, res) => {
  const id = assertObjectId(req.params.id, "الصورة غير موجودة");
  const content = await SiteContent.findOne({ key: "main" }).lean();
  if (!content || !publishedImageIds(content).has(id)) throw new AppError("الصورة غير موجودة", 404);
  const media = await SiteMedia.findById(id).lean();
  if (!media || media.scanStatus !== "clean") throw new AppError("الصورة غير موجودة", 404);
  if (!storage.enabled() || !(await storage.exists(media.storageKey))) throw new AppError("الصورة غير موجودة", 404);
  res.set({
    "Content-Type": media.mime,
    "Content-Length": String(media.size),
    "Cache-Control": "public, max-age=604800, immutable",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  const stream = storage.openRead(media.storageKey);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
});

// GET /api/site/content (إدارة المحتوى)
exports.getContent = catchAsync(async (req, res) => {
  const content = await loadContent();
  const ids = [content.hero?.imageId, ...(content.news?.items || []).map((i) => i.imageId), ...(content.programs?.items || []).map((i) => i.imageId), ...(content.initiatives?.items || []).map((i) => i.imageId)].filter(Boolean);
  const media = await SiteMedia.find({ _id: { $in: ids } }).select("scanStatus").lean();
  res.json({
    success: true,
    data: {
      content: content.toObject(),
      media: Object.fromEntries(media.map((m) => [String(m._id), { scanStatus: m.scanStatus }])),
    },
  });
});

// PUT /api/site/content
exports.updateContent = catchAsync(async (req, res) => {
  const content = await loadContent();
  const before = content.toObject();
  const parsed = await parseContent(req.body);
  content.set({ ...parsed, updatedBy: req.user._id });
  await content.save();
  const sections = ["hero", "about", "features", "programs", "initiatives", "news", "faq", "contact", "join"];
  const changed = sections.filter((key) => JSON.stringify(audit.clean(before[key]) ?? null) !== JSON.stringify(audit.clean(content.toObject()[key]) ?? null));
  if (changed.length) {
    await audit.record(req.user, {
      action: "site.content_update", entity: { type: "site", id: content._id, label: "الموقع العام" },
      summary: `تعديل محتوى الموقع العام (${changed.join("، ")})`,
      meta: { sections: changed },
    });
  }
  res.json({ success: true, message: "تم حفظ محتوى الموقع", data: { content: content.toObject() } });
});

// POST /api/site/media — صورة (JPEG/PNG/WebP حتى 3MB)، فحص فيروسات قبل أي عرض
exports.uploadMedia = catchAsync(async (req, res) => {
  if (!storage.enabled()) throw new AppError("رفع الصور غير مفعّل حاليًا على الخادم", 503);
  if (overLimit(`site-media:${req.user._id}`, 30, 10 * 60 * 1000)) throw new AppError("محاولات رفع كثيرة. انتظر قليلًا", 429);
  const buffer = req.body;
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new AppError("الملف فارغ", 400);
  if (buffer.length > IMAGE_MAX) throw new AppError("حجم الصورة أكبر من 3 ميجابايت", 413);
  const type = sniff(buffer);
  if (!type || !IMAGE_MIMES.includes(type.mime)) throw new AppError("المسموح صور JPG أو PNG أو WebP فقط", 415);
  const key = await storage.save(buffer);
  const media = await SiteMedia.create({ uploader: req.user._id, mime: type.mime, size: buffer.length, storageKey: key });
  const outcome = await scanBuffer(buffer).catch(() => ({ status: "failed", result: "scan_error" }));
  media.scanStatus = outcome.status;
  media.scanResult = outcome.result;
  media.scannedAt = new Date();
  await media.save();
  if (outcome.status === "infected") {
    await storage.remove(key).catch(() => {});
    throw new AppError("تم رفض الصورة لأن الفحص كشف أنها غير آمنة", 422);
  }
  await audit.record(req.user, {
    action: "site.media_upload", entity: { type: "site_media", id: media._id, label: "صورة الموقع" },
    summary: "رفع صورة للموقع العام", meta: { scanStatus: media.scanStatus, size: media.size },
  });
  res.status(201).json({ success: true, data: { id: media._id, scanStatus: media.scanStatus } });
});

// GET /api/site/media/:id/preview — معاينة للطاقم قبل النشر (سليمة فقط)
exports.previewMedia = catchAsync(async (req, res) => {
  const media = await SiteMedia.findById(assertObjectId(req.params.id, "الصورة غير موجودة")).lean();
  if (!media || media.scanStatus !== "clean") throw new AppError("الصورة غير متاحة للمعاينة", 404);
  if (!storage.enabled() || !(await storage.exists(media.storageKey))) throw new AppError("الصورة غير موجودة", 404);
  res.set({ "Content-Type": media.mime, "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'; sandbox" });
  storage.openRead(media.storageKey).on("error", () => res.destroy()).pipe(res);
});

// ===== طلبات الانضمام =====
const PUBLIC_LIMIT = { ip: 5, ipWindow: 60 * 60 * 1000, phone: 3, phoneWindow: 24 * 60 * 60 * 1000 };

function cleanName(value, label) {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (name.length < 3 || name.length > 80) throw new AppError(`${label} يجب أن يكون بين 3 و80 حرفًا`, 400);
  return name;
}

// POST /api/site/join-requests (عام)
exports.createJoinRequest = catchAsync(async (req, res) => {
  const body = req.body || {};
  // honeypot: حقل مخفي لا يملؤه إلا البرامج الآلية — نرد بنجاح شكلي بدون حفظ
  if (typeof body.website === "string" && body.website.trim()) {
    return res.status(201).json({ success: true, message: "تم استلام طلبك", data: { number: null } });
  }
  if (overLimit(`join:ip:${req.ip}`, PUBLIC_LIMIT.ip, PUBLIC_LIMIT.ipWindow)) {
    throw new AppError("أرسلت طلبات كثيرة. حاول مرة أخرى بعد ساعة", 429);
  }
  const content = await SiteContent.findOne({ key: "main" }).select("join programs").lean();
  if (content && content.join?.enabled === false) throw new AppError("استقبال طلبات الانضمام متوقف حاليًا. تواصل مع المركز", 403);

  const guardianName = cleanName(body.guardianName, "اسم ولي الأمر");
  const studentName = cleanName(body.studentName, "اسم الطالب");
  if ((typeof body.phone !== "string" && typeof body.phone !== "number") || String(body.phone).length > 32) throw new AppError("رقم الهاتف غير صحيح", 400);
  const phone = normalizePhone(body.phone);
  if (!isEgyptianPhone(phone)) throw new AppError("رقم الهاتف غير صحيح. اكتب رقمًا مصريًا مثل 01012345678", 400);
  let studentAge;
  if (body.studentAge !== undefined && body.studentAge !== null && body.studentAge !== "") {
    studentAge = Number(body.studentAge);
    if (!Number.isInteger(studentAge) || studentAge < 3 || studentAge > 80) throw new AppError("عمر الطالب غير صحيح", 400);
  }
  const gender = ["male", "female"].includes(body.gender) ? body.gender : undefined;
  const deliveryPreference = ["in_person", "online", "any"].includes(body.deliveryPreference) ? body.deliveryPreference : "any";
  const notes = typeof body.notes === "string" ? body.notes.trim().slice(0, 500) : undefined;
  let program = null;
  if (body.program) {
    const id = optionalId(body.program);
    const published = content?.programs?.visible && (content.programs.items || []).some((i) => i.published && String(i.program) === id);
    if (!id || !published) throw new AppError("البرنامج المختار غير متاح", 400);
    program = id;
  }
  if (overLimit(`join:phone:${phone}`, PUBLIC_LIMIT.phone, PUBLIC_LIMIT.phoneWindow)) {
    throw new AppError("تم إرسال طلبات كثيرة بهذا الرقم. سيتواصل معك المركز قريبًا", 429);
  }
  const DUPLICATE = "لديك طلب انضمام قيد المتابعة بهذا الرقم بالفعل، وسيتواصل معك المركز قريبًا";
  if (await JoinRequest.exists({ phone, open: true })) throw new AppError(DUPLICATE, 409);

  let request;
  try {
    request = await JoinRequest.create({
      number: await nextSequence("joinRequest"),
      guardianName, phone, studentName, studentAge, gender, program, deliveryPreference, notes,
      history: [{ to: "new", byName: "الموقع العام" }],
    });
  } catch (error) {
    if (error?.code === 11000) throw new AppError(DUPLICATE, 409);
    throw error;
  }

  // إشعار الإدارة ومن لديه صلاحية إدارة الموقع (بدون رقم الهاتف في نص الإشعار)
  const recipients = await User.find({
    active: true,
    $or: [{ role: "admin" }, { role: { $in: ["teacher", "supervisor"] }, permissions: "site_content" }],
  }).select("_id").lean();
  await notify(recipients.map((user) => ({
    user: user._id, type: "join_request", key: `join_request:${request._id}`,
    title: `طلب انضمام جديد #${request.number}`,
    body: `${studentName}${studentAge ? ` (${studentAge} سنة)` : ""} — ولي الأمر ${guardianName}`,
    link: "/dashboard/site/requests",
  })));

  res.status(201).json({ success: true, message: "تم استلام طلبك بنجاح", data: { number: request.number } });
});

const requestView = (item) => ({
  _id: item._id, number: item.number, guardianName: item.guardianName, phone: item.phone, studentName: item.studentName,
  studentAge: item.studentAge ?? null, gender: item.gender || null, deliveryPreference: item.deliveryPreference,
  program: item.program ? { _id: item.program._id || item.program, name: item.program.name || null } : null,
  notes: item.notes || "", status: item.status, internalNote: item.internalNote || "", history: item.history || [],
  createdAt: item.createdAt, updatedAt: item.updatedAt,
});

// GET /api/site/join-requests?status=&q=&page=
exports.listJoinRequests = catchAsync(async (req, res) => {
  const filter = {};
  if (req.query.status === "open") filter.open = true;
  else if (JOIN_STATUSES.includes(req.query.status)) filter.status = req.query.status;
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 60) : "";
  if (q) {
    const regex = new RegExp(escapeRegex(q), "i");
    const or = [{ guardianName: regex }, { studentName: regex }, { phone: new RegExp(escapeRegex(normalizePhone(q) || q)) }];
    if (/^\d+$/.test(q)) or.push({ number: Number(q) });
    filter.$or = or;
  }
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const [items, total, counts] = await Promise.all([
    JoinRequest.find(filter).sort("-createdAt").skip((page - 1) * limit).limit(limit).populate("program", "name").lean(),
    JoinRequest.countDocuments(filter),
    JoinRequest.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
  ]);
  res.json({
    success: true, results: items.length, total, page, pages: Math.ceil(total / limit) || 1,
    counts: Object.fromEntries(counts.map((c) => [c._id, c.count])),
    data: items.map(requestView),
  });
});

// PATCH /api/site/join-requests/:id { status?, internalNote? }
exports.updateJoinRequest = catchAsync(async (req, res) => {
  const item = await JoinRequest.findById(assertObjectId(req.params.id, "الطلب غير موجود"));
  if (!item) throw new AppError("الطلب غير موجود", 404);
  const body = req.body || {};
  const changes = [];
  if (body.status !== undefined) {
    if (!JOIN_STATUSES.includes(body.status)) throw new AppError("حالة الطلب غير صحيحة", 400);
    if (body.status !== item.status) {
      // إعادة فتح طلب مع وجود طلب مفتوح آخر لنفس الرقم ممنوعة
      if (JoinRequest.OPEN_STATUSES.includes(body.status) && !item.open
        && (await JoinRequest.exists({ phone: item.phone, open: true, _id: { $ne: item._id } }))) {
        throw new AppError("يوجد طلب آخر مفتوح لنفس الرقم", 409);
      }
      changes.push({ field: "status", from: item.status, to: body.status });
      item.history.push({ by: req.user._id, byName: req.user.name, from: item.status, to: body.status, note: typeof body.note === "string" ? body.note.trim().slice(0, 300) : undefined });
      item.status = body.status;
    }
  }
  if (body.internalNote !== undefined) {
    if (body.internalNote !== null && typeof body.internalNote !== "string") throw new AppError("الملاحظة غير صحيحة", 400);
    const note = (body.internalNote || "").trim().slice(0, 1000);
    if (note !== (item.internalNote || "")) {
      changes.push({ field: "internalNote", from: item.internalNote ? "(ملاحظة)" : null, to: note ? "(ملاحظة)" : null });
      item.internalNote = note;
    }
  }
  if (changes.length) {
    await item.save();
    await audit.record(req.user, {
      action: "site.join_request_update", entity: { type: "join_request", id: item._id, label: `طلب انضمام #${item.number}` },
      summary: `تحديث طلب الانضمام #${item.number}`, changes,
    });
  }
  await item.populate("program", "name");
  res.json({ success: true, message: "تم تحديث الطلب", data: requestView(item.toObject()) });
});

module.exports.publicPayload = publicPayload;
