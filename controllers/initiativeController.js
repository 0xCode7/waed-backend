// المبادرات التربوية (أولها رجال الفجر).
// - كل قرارات الوقت بساعة الخادم (utils/clock) وبتوقيت المبادرة؛ وقت الجهاز لا يُستخدم.
// - وسائط الإثبات خاصة بالمراجعين فقط، ولا تظهر في الترتيب أبدًا. الترتيب داخلي وغير منشور للعامة.
// - الصورة أو التسجيل ليسا إثباتًا قطعيًا لأداء الصلاة؛ هما وسيلة متابعة تشجيعية تخضع للمراجعة.
const crypto = require("crypto");
const { Initiative, InitiativeConsent, InitiativeAttempt, InitiativeEntry, InitiativeMedia, METHODS } = require("../models/initiativeModel");
const Student = require("../models/studentModel");
const Halaqa = require("../models/halaqaModel");
const User = require("../models/userModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const audit = require("../utils/audit");
const { notify } = require("../utils/notify");
const { assertObjectId } = require("../utils/validation");
const { halaqaFilterFor } = require("../utils/scope");
const { hasPermission } = require("./authController");
const storage = require("../utils/chatStorage");
const { sniff, MB } = require("../utils/fileType");
const { scanMedia } = require("../utils/initiativeMedia");
const { FAJR_PLACES } = require("../utils/dailyEvaluation");
const clock = require("../utils/clock");
const L = require("../utils/initiatives");
const fajrCall = require("../utils/fajrCall");

const MANAGE = "student_affairs";
const ATTEMPT_MINUTES = 10;
const MAX_MEDIA = 6 * MB;
const SIMILAR_DISTANCE = 5;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const isManager = (user) => hasPermission(user, MANAGE);
const sid = (value) => String(value?._id || value);

// حد بسيط للمحاولات لكل مستخدم (في الذاكرة)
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
  if (bucket.count > max) throw new AppError("محاولات كثيرة. انتظر قليلًا ثم حاول مرة أخرى.", 429);
}

// ===== الإعدادات =====
const FAJR_PRESET = {
  name: "رجال الفجر",
  description: "مبادرة تربوية لتشجيع أبنائنا على صلاة الفجر والمواظبة عليها. سجّل مشاركتك يوميًا قبل الموعد المحدد.",
  preset: "fajr",
  window: { opensAt: "00:00", closesAt: "06:00" },
  methods: ["photo", "audio", "declaration"],
  allowParentProxy: true,
  requireConsent: true,
  autoApprove: true,
  points: { perDay: 1, streakBonus: { every: 7, bonus: 2 } },
  mediaRetentionDays: 14,
  leaderboard: { shortNames: true },
  call: { enabled: true, offsetMinutes: 10 },
};

// مبادرات جاهزة تانية: الصلوات الخمس والورد اليومي (إقرار يومي من الطالب أو ولي الأمر، طول اليوم)
const PRAYERS_PRESET = {
  name: "الصلوات الخمس",
  description: "سجّل كل يوم إنك صليت الصلوات الخمس في وقتها. الاستمرار بيزوّد نقاطك.",
  preset: "prayers",
  window: { opensAt: "00:00", closesAt: "23:59" },
  methods: ["declaration"],
  allowParentProxy: true,
  requireConsent: false,
  autoApprove: true,
  points: { perDay: 1, streakBonus: { every: 7, bonus: 2 } },
  mediaRetentionDays: 14,
  leaderboard: { shortNames: true },
  call: { enabled: false, offsetMinutes: 10 },
};
const WIRD_PRESET = {
  name: "الورد اليومي",
  description: "سجّل كل يوم إنك قريت وردك من القرآن في البيت. ممكن تسجل صوتك وانت بتقرا.",
  preset: "wird",
  window: { opensAt: "00:00", closesAt: "23:59" },
  methods: ["declaration", "audio"],
  allowParentProxy: true,
  requireConsent: true,
  autoApprove: true,
  points: { perDay: 1, streakBonus: { every: 7, bonus: 2 } },
  mediaRetentionDays: 14,
  leaderboard: { shortNames: true },
  call: { enabled: false, offsetMinutes: 10 },
};
const PRESETS = { fajr: FAJR_PRESET, prayers: PRAYERS_PRESET, wird: WIRD_PRESET };

const SETTING_FIELDS = ["name", "description", "startDay", "endDay", "halaqas", "includeStudents", "timezone", "window", "methods",
  "allowParentProxy", "requireConsent", "autoApprove", "publicJoin", "points", "mediaRetentionDays", "leaderboard", "call", "status"];

function validTimeZone(tz) {
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
}

async function parseSettings(body, existing = {}) {
  const out = {};
  const bool = (key) => {
    if (body[key] === undefined) return;
    if (typeof body[key] !== "boolean") throw new AppError("قيمة غير صحيحة في الإعدادات", 400);
    out[key] = body[key];
  };
  if (body.name !== undefined) {
    const name = String(body.name || "").trim();
    if (name.length < 3 || name.length > 80) throw new AppError("اسم المبادرة بين 3 و80 حرفًا", 400);
    out.name = name;
  }
  if (body.description !== undefined) out.description = String(body.description || "").trim().slice(0, 1000);
  for (const key of ["startDay", "endDay"]) {
    if (body[key] !== undefined) {
      if (typeof body[key] !== "string" || !DAY_RE.test(body[key])) throw new AppError("تاريخ المبادرة غير صحيح", 400);
      out[key] = body[key];
    }
  }
  const start = out.startDay || existing.startDay;
  const end = out.endDay || existing.endDay;
  if (!start || !end) throw new AppError("حدد تاريخ بداية ونهاية المبادرة", 400);
  if (start > end) throw new AppError("بداية المبادرة يجب أن تكون قبل نهايتها", 400);
  if (L.daysBetween(start, end) > 366) throw new AppError("مدة المبادرة لا تزيد عن سنة", 400);
  for (const [key, model] of [["halaqas", Halaqa], ["includeStudents", Student]]) {
    if (body[key] === undefined) continue;
    if (!Array.isArray(body[key]) || body[key].length > 500) throw new AppError("قائمة غير صحيحة", 400);
    const ids = [...new Set(body[key].map((id) => assertObjectId(String(id))))];
    if ((await model.countDocuments({ _id: { $in: ids } })) !== ids.length) throw new AppError(key === "halaqas" ? "إحدى الحلقات غير موجودة" : "أحد الطلاب غير موجود", 400);
    out[key] = ids;
  }
  if (body.timezone !== undefined) {
    if (typeof body.timezone !== "string" || !validTimeZone(body.timezone)) throw new AppError("المنطقة الزمنية غير صحيحة", 400);
    out.timezone = body.timezone;
  }
  if (body.window !== undefined) {
    const opensAt = body.window?.opensAt ?? existing.window?.opensAt ?? "00:00";
    const closesAt = body.window?.closesAt ?? existing.window?.closesAt ?? "06:00";
    if (!TIME_RE.test(opensAt) || !TIME_RE.test(closesAt)) throw new AppError("وقت التسجيل غير صحيح", 400);
    if (L.toMinutes(opensAt) >= L.toMinutes(closesAt)) throw new AppError("وقت فتح التسجيل يجب أن يسبق وقت الإغلاق في نفس اليوم", 400);
    out.window = { opensAt, closesAt };
  }
  if (body.methods !== undefined) {
    if (!Array.isArray(body.methods) || !body.methods.length || body.methods.some((m) => !METHODS.includes(m))) throw new AppError("اختر وسيلة مشاركة واحدة على الأقل", 400);
    out.methods = [...new Set(body.methods)];
  }
  ["allowParentProxy", "requireConsent", "autoApprove", "publicJoin"].forEach(bool);
  if (body.points !== undefined) {
    const num = (v, max) => {
      const n = Number(v ?? 0);
      if (!Number.isInteger(n) || n < 0 || n > max) throw new AppError("قواعد النقاط غير صحيحة", 400);
      return n;
    };
    out.points = {
      perDay: num(body.points?.perDay ?? 1, 100),
      streakBonus: { every: num(body.points?.streakBonus?.every, 365), bonus: num(body.points?.streakBonus?.bonus, 100) },
    };
    if (out.points.perDay < 1) throw new AppError("نقاط اليوم يجب أن تكون 1 على الأقل", 400);
  }
  if (body.mediaRetentionDays !== undefined) {
    const n = Number(body.mediaRetentionDays);
    if (!Number.isInteger(n) || n < 1 || n > 90) throw new AppError("مدة الاحتفاظ بالوسائط من 1 إلى 90 يومًا", 400);
    out.mediaRetentionDays = n;
  }
  if (body.leaderboard !== undefined) {
    if (typeof body.leaderboard?.shortNames !== "boolean") throw new AppError("إعداد الترتيب غير صحيح", 400);
    out.leaderboard = { shortNames: body.leaderboard.shortNames };
  }
  if (body.call !== undefined) {
    const call = body.call;
    if (!call || typeof call !== "object") throw new AppError("إعدادات نداء الفجر غير صحيحة", 400);
    const next = { ...(existing.call?.toObject?.() || existing.call || {}) };
    if (call.enabled !== undefined) {
      if (typeof call.enabled !== "boolean") throw new AppError("إعدادات نداء الفجر غير صحيحة", 400);
      next.enabled = call.enabled;
    }
    if (call.offsetMinutes !== undefined) {
      const n = Number(call.offsetMinutes);
      if (!Number.isInteger(n) || n < 0 || n > 120) throw new AppError("موعد نداء الفجر من 0 إلى 120 دقيقة بعد الأذان", 400);
      next.offsetMinutes = n;
    }
    for (const [key, limit] of [["lat", 60], ["lng", 180]]) {
      if (call[key] === undefined) continue;
      const n = Number(call[key]);
      if (!Number.isFinite(n) || Math.abs(n) > limit) throw new AppError("إحداثيات مكان المركز غير صحيحة", 400);
      next[key] = Math.round(n * 10000) / 10000;
    }
    out.call = next;
  }
  if (body.status !== undefined) {
    if (!["draft", "active", "ended"].includes(body.status)) throw new AppError("حالة المبادرة غير صحيحة", 400);
    out.status = body.status;
  }
  const halaqas = out.halaqas || existing.halaqas || [];
  const include = out.includeStudents || existing.includeStudents || [];
  if ((out.status || existing.status) === "active" && !halaqas.length && !include.length && !(out.publicJoin ?? existing.publicJoin)) {
    throw new AppError("اختر الحلقات المشاركة أو افتح المبادرة للجميع قبل تفعيلها", 400);
  }
  return out;
}

// ===== الصلاحيات والأهلية =====
async function loadInitiative(id) {
  const initiative = await Initiative.findById(assertObjectId(id, "المبادرة غير موجودة"));
  if (!initiative) throw new AppError("المبادرة غير موجودة", 404);
  return initiative;
}

const eligibleFilter = (initiative) => ({
  active: true,
  $or: [{ halaqa: { $in: initiative.halaqas || [] } }, { _id: { $in: initiative.includeStudents || [] } }],
});

const isEligible = (initiative, student) => Boolean(student?.active) && (
  (initiative.halaqas || []).some((h) => sid(h) === sid(student.halaqa))
  || (initiative.includeStudents || []).some((s) => sid(s) === sid(student._id)));

// صلاحية العرض: المدير، أو المعلم/المشرف لحلقة مشاركة، أو ولي أمر/طالب مؤهل
async function viewAccess(user, initiative) {
  if (isManager(user)) return { manager: true, students: [] };
  if (initiative.status === "draft") throw new AppError("المبادرة غير موجودة", 404);
  if (["teacher", "supervisor"].includes(user.role)) {
    const filter = halaqaFilterFor(user);
    const own = await Halaqa.countDocuments({ ...filter, _id: { $in: initiative.halaqas || [] } });
    if (own) return { manager: false, staff: true, students: [] };
  }
  if (user.role === "parent" || user.role === "student") {
    const filter = user.role === "parent" ? { parent: user._id } : { userAccount: user._id };
    const students = await Student.find({ ...filter, ...eligibleFilter(initiative) }).select("fullName halaqa active parent").lean();
    if (students.length) return { manager: false, students };
  }
  throw new AppError("المبادرة غير متاحة لك", 403);
}

// الطالب الذي يشارك المستخدم باسمه (الطالب نفسه، أو ولي الأمر نيابة عن ابنه إن سمحت الإدارة)
async function participantFor(user, initiative, studentId) {
  let student;
  if (user.role === "student") {
    student = await Student.findOne({ userAccount: user._id, active: true }).lean();
    if (!student || (studentId && sid(studentId) !== sid(student._id))) throw new AppError("لا يمكنك المشاركة باسم طالب آخر", 403);
  } else if (user.role === "parent") {
    if (!initiative.allowParentProxy) throw new AppError("هذه المبادرة لا تسمح بالمشاركة نيابة عن الابن", 403);
    student = await Student.findOne({ _id: assertObjectId(String(studentId || ""), "اختر الابن"), parent: user._id, active: true }).lean();
    if (!student) throw new AppError("الابن غير موجود أو غير مرتبط بحسابك", 404);
  } else {
    throw new AppError("المشاركة متاحة للطالب أو ولي الأمر فقط", 403);
  }
  if (!isEligible(initiative, student)) throw new AppError("الطالب غير مشارك في هذه المبادرة", 403);
  return student;
}

async function consentOf(initiative, student) {
  return InitiativeConsent.findOne({ initiative: initiative._id, student: student._id }).lean();
}

function assertConsent(initiative, consent, method) {
  if (initiative.requireConsent && !consent?.participate) throw new AppError("مطلوب موافقة ولي الأمر على المشاركة أولًا", 403, "CONSENT_REQUIRED");
  if (method && method !== "declaration" && !consent?.media) {
    throw new AppError("رفع الصور أو التسجيلات يحتاج موافقة ولي الأمر. يمكنك المشاركة بالتأكيد الكتابي بدلًا منها", 403, "MEDIA_CONSENT_REQUIRED");
  }
}

function assertOpen(initiative) {
  const state = L.windowState(initiative, clock.now());
  if (state.open) return state;
  const messages = {
    inactive: "المبادرة غير مفعلة حاليًا",
    not_started: "المبادرة لم تبدأ بعد",
    ended: "انتهت المبادرة",
    before_window: `التسجيل يبدأ اليوم الساعة ${state.opensAt}`,
    closed_today: `انتهى وقت التسجيل لهذا اليوم (حتى الساعة ${state.closesAt}). يمكنك المشاركة غدًا بإذن الله`,
  };
  throw new AppError(messages[state.state] || "التسجيل مغلق", 400, "WINDOW_CLOSED");
}

// ===== العرض =====
// إعدادات نداء الفجر + موعد نشر اليوم (للعرض في الإعدادات)
function callView(initiative) {
  const call = initiative.call || {};
  const day = L.localParts(clock.now(), initiative.timezone).day;
  const at = fajrCall.postTimeFor(initiative, day);
  return {
    enabled: call.enabled !== false, offsetMinutes: call.offsetMinutes ?? 10, lat: call.lat ?? null, lng: call.lng ?? null,
    todayAt: at ? at.toISOString() : null,
  };
}

const publicView = (initiative, manager) => {
  const base = {
    id: initiative._id, name: initiative.name, description: initiative.description, preset: initiative.preset,
    startDay: initiative.startDay, endDay: initiative.endDay, status: initiative.status, timezone: initiative.timezone,
    window: initiative.window, methods: initiative.methods, allowParentProxy: initiative.allowParentProxy,
    requireConsent: initiative.requireConsent, points: initiative.points, leaderboard: initiative.leaderboard,
    mediaRetentionDays: initiative.mediaRetentionDays,
  };
  if (!manager) return base;
  return {
    ...base, halaqas: initiative.halaqas, includeStudents: initiative.includeStudents, autoApprove: initiative.autoApprove, publicJoin: Boolean(initiative.publicJoin),
    createdAt: initiative.createdAt,
    ...(initiative.preset === "fajr" ? { call: callView(initiative) } : {}),
  };
};

// GET /api/initiatives
exports.list = catchAsync(async (req, res) => {
  const user = req.user;
  let initiatives;
  let childrenByInitiative = new Map();
  if (isManager(user)) {
    initiatives = await Initiative.find().sort("-createdAt").lean();
  } else if (["teacher", "supervisor"].includes(user.role)) {
    const halaqas = (await Halaqa.find(halaqaFilterFor(user)).select("_id").lean()).map((h) => h._id);
    initiatives = await Initiative.find({ status: { $ne: "draft" }, halaqas: { $in: halaqas } }).sort("-startDay").lean();
  } else if (["parent", "student"].includes(user.role)) {
    const students = await Student.find({ ...(user.role === "parent" ? { parent: user._id } : { userAccount: user._id }), active: true })
      .select("fullName halaqa active").lean();
    if (!students.length) return res.json({ success: true, data: [] });
    const all = await Initiative.find({
      status: { $ne: "draft" },
      $or: [{ halaqas: { $in: students.map((s) => s.halaqa).filter(Boolean) } }, { includeStudents: { $in: students.map((s) => s._id) } }],
    }).sort("-startDay").lean();
    initiatives = all;
    all.forEach((item) => childrenByInitiative.set(sid(item._id), students.filter((s) => isEligible(item, s)).map((s) => ({ id: s._id, name: s.fullName }))));
  } else {
    initiatives = [];
  }
  const now = clock.now();
  res.json({
    success: true,
    data: initiatives.map((item) => ({
      ...publicView(item, isManager(user)),
      windowState: L.windowState(item, now),
      ...(childrenByInitiative.size ? { students: childrenByInitiative.get(sid(item._id)) || [] } : {}),
    })),
  });
});

// GET /api/initiatives/presets — القوالب الجاهزة (لا تُنشأ تلقائيًا)
exports.presets = (req, res) => res.json({ success: true, data: Object.entries(PRESETS).map(([key, preset]) => ({ key, ...preset })) });

// POST /api/initiatives { preset?: "fajr" | "prayers" | "wird", ...settings }
exports.create = catchAsync(async (req, res) => {
  const body = req.body || {};
  const base = PRESETS[body.preset] ? { ...PRESETS[body.preset] } : { preset: null };
  const merged = { ...base, ...body, status: body.status || "draft" };
  const settings = await parseSettings(merged, {});
  const initiative = await Initiative.create({ ...settings, preset: base.preset, createdBy: req.user._id });
  await audit.record(req.user, {
    action: "initiative.create", entity: { type: "initiative", id: initiative._id, label: initiative.name },
    summary: `إنشاء مبادرة ${initiative.name}`, meta: { preset: base.preset },
  });
  res.status(201).json({ success: true, data: publicView(initiative.toObject(), true) });
});

// GET /api/initiatives/:id
exports.get = catchAsync(async (req, res) => {
  const initiative = await loadInitiative(req.params.id);
  const access = await viewAccess(req.user, initiative);
  let halaqas = [];
  if (access.manager || access.staff) halaqas = await Halaqa.find({ _id: { $in: initiative.halaqas } }).select("name").lean();
  res.json({
    success: true,
    data: {
      ...publicView(initiative.toObject(), access.manager),
      halaqaNames: halaqas.map((h) => ({ id: h._id, name: h.name })),
      windowState: L.windowState(initiative, clock.now()),
      access: { manager: access.manager, staff: Boolean(access.staff) },
      students: access.students.map((s) => ({ id: s._id, name: s.fullName })),
    },
  });
});

// PATCH /api/initiatives/:id
exports.update = catchAsync(async (req, res) => {
  const initiative = await loadInitiative(req.params.id);
  const before = initiative.toObject();
  const body = Object.fromEntries(Object.entries(req.body || {}).filter(([key]) => SETTING_FIELDS.includes(key)));
  const updates = await parseSettings(body, before);
  initiative.set(updates);
  await initiative.save();
  if (before.status !== "ended" && initiative.status === "ended") require("../utils/automationEngine").emit("initiative.ended", { initiative: initiative._id });
  const changes = audit.diff(before, initiative.toObject(), Object.keys(updates));
  if (changes.length) {
    await audit.record(req.user, {
      action: "initiative.update", entity: { type: "initiative", id: initiative._id, label: initiative.name },
      summary: `تعديل إعدادات مبادرة ${initiative.name}`, changes,
    });
  }
  res.json({ success: true, data: publicView(initiative.toObject(), true) });
});

// ===== الموافقة =====
// POST /api/initiatives/:id/consent { student, participate, media } — ولي الأمر لابنه فقط
exports.setConsent = catchAsync(async (req, res) => {
  const initiative = await loadInitiative(req.params.id);
  if (req.user.role !== "parent") throw new AppError("الموافقة من ولي الأمر فقط", 403);
  const student = await Student.findOne({ _id: assertObjectId(String(req.body?.student || ""), "اختر الابن"), parent: req.user._id, active: true }).lean();
  if (!student) throw new AppError("الابن غير موجود أو غير مرتبط بحسابك", 404);
  if (!isEligible(initiative, student) || initiative.status === "draft") throw new AppError("الطالب غير مشارك في هذه المبادرة", 403);
  const participate = req.body?.participate === true;
  const media = participate && req.body?.media === true;
  const consent = await InitiativeConsent.findOneAndUpdate(
    { initiative: initiative._id, student: student._id },
    { parent: req.user._id, participate, media },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );
  await audit.record(req.user, {
    action: "initiative.consent", entity: { type: "initiative", id: initiative._id, label: initiative.name },
    summary: `موافقة ولي الأمر لـ ${student.fullName}: مشاركة ${participate ? "نعم" : "لا"}، وسائط ${media ? "نعم" : "لا"}`,
  });
  res.json({ success: true, data: { participate: consent.participate, media: consent.media } });
});

// ===== المشاركة =====
// POST /api/initiatives/:id/attempts { student? }
exports.startAttempt = catchAsync(async (req, res) => {
  const initiative = await loadInitiative(req.params.id);
  limit(`init-attempt:${req.user._id}`, 30, 10 * 60 * 1000);
  const student = await participantFor(req.user, initiative, req.body?.student);
  const state = assertOpen(initiative);
  assertConsent(initiative, await consentOf(initiative, student));
  if (await InitiativeEntry.exists({ initiative: initiative._id, student: student._id, day: state.day })) {
    throw new AppError("تم تسجيل مشاركة اليوم بالفعل", 409, "ALREADY_SUBMITTED");
  }
  const now = clock.now();
  const code = Array.from(crypto.randomBytes(6), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  const nonce = crypto.randomBytes(16).toString("hex");
  const closes = new Date(state.closesAtInstant);
  const expiresAt = new Date(Math.min(now.getTime() + ATTEMPT_MINUTES * 60 * 1000, closes.getTime()));
  const attempt = await InitiativeAttempt.create({ initiative: initiative._id, student: student._id, user: req.user._id, day: state.day, code, nonce, expiresAt });
  res.status(201).json({
    success: true,
    data: { attemptId: attempt._id, code, nonce, expiresAt, serverNow: now.toISOString(), day: state.day, closesAt: state.closesAtInstant },
  });
});

// المحاولة الصالحة لهذا المستخدم (رمزها السري nonce مطلوب)
async function ownAttempt(req, initiative, attemptId, nonce) {
  const attempt = await InitiativeAttempt.findOne({ _id: assertObjectId(String(attemptId || ""), "المحاولة غير صحيحة"), initiative: initiative._id })
    .select("+nonce");
  if (!attempt || sid(attempt.user) !== sid(req.user._id)) throw new AppError("المحاولة غير موجودة", 404);
  const given = Buffer.from(String(nonce || ""));
  const expected = Buffer.from(attempt.nonce);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw new AppError("المحاولة غير صحيحة", 403);
  if (attempt.usedAt) throw new AppError("تم إرسال هذه المحاولة بالفعل", 409, "ATTEMPT_USED");
  if (attempt.expiresAt <= clock.now()) throw new AppError("انتهت صلاحية المحاولة. ابدأ محاولة جديدة", 400, "ATTEMPT_EXPIRED");
  return attempt;
}

// POST /api/initiatives/:id/attempts/:attemptId/media (ملف خام ≤ 6MB) — صورة من الكاميرا أو تسجيل صوتي
exports.uploadMedia = catchAsync(async (req, res) => {
  if (!storage.enabled()) throw new AppError("رفع الوسائط غير مفعّل حاليًا على الخادم. استخدم التأكيد الكتابي", 503);
  const initiative = await loadInitiative(req.params.id);
  limit(`init-media:${req.user._id}`, 20, 10 * 60 * 1000);
  const attempt = await ownAttempt(req, initiative, req.params.attemptId, req.get("X-Attempt-Nonce"));
  const student = await participantFor(req.user, initiative, attempt.student);
  assertOpen(initiative);
  if (attempt.media) throw new AppError("تم رفع ملف لهذه المحاولة بالفعل", 409);
  const buffer = req.body;
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new AppError("الملف فارغ", 400);
  if (buffer.length > MAX_MEDIA) throw new AppError("حجم الملف أكبر من المسموح (6 ميجابايت)", 413);
  const type = sniff(buffer);
  let kind = null;
  if (type && ["image/jpeg", "image/png", "image/webp"].includes(type.mime)) kind = "image";
  else if (type && (["audio/webm", "audio/ogg", "audio/mp4"].includes(type.mime) || ["video/webm", "video/mp4"].includes(type.mime))) kind = "audio";
  if (!kind) throw new AppError("نوع الملف غير مسموح. المسموح صورة من الكاميرا أو تسجيل صوتي", 415);
  const method = kind === "image" ? "photo" : "audio";
  if (!initiative.methods.includes(method)) throw new AppError("وسيلة المشاركة غير متاحة في هذه المبادرة", 400);
  assertConsent(initiative, await consentOf(initiative, student), method);
  const aHashRaw = String(req.get("X-Image-Hash") || "").toLowerCase();
  const media = await InitiativeMedia.create({
    initiative: initiative._id, student: student._id, attempt: attempt._id, uploader: req.user._id, kind,
    mime: type.mime.replace(/^video\//, "audio/"), size: buffer.length, storageKey: await storage.save(buffer),
    sha256: crypto.createHash("sha256").update(buffer).digest("hex"),
    aHash: kind === "image" && /^[0-9a-f]{16}$/.test(aHashRaw) ? aHashRaw : null,
  });
  const linked = await InitiativeAttempt.findOneAndUpdate({ _id: attempt._id, media: null, usedAt: null }, { media: media._id });
  if (!linked) {
    await storage.remove(media.storageKey).catch(() => {});
    await InitiativeMedia.updateOne({ _id: media._id }, { purgedAt: clock.now(), purgeReason: "race" });
    throw new AppError("تم رفع ملف لهذه المحاولة بالفعل", 409);
  }
  // فحص ClamAV فوري: المصاب يُحذف ويُرفض؛ تعذر الفحص لا يعني السلامة (يُعاد لاحقًا ويُعلَّم للمراجعة)
  const scan = await scanMedia(media, buffer);
  if (scan === "infected") {
    await InitiativeAttempt.updateOne({ _id: attempt._id }, { media: null });
    throw new AppError("تم رفض الملف لأن فحص الأمان كشف أنه غير آمن", 422);
  }
  res.status(201).json({ success: true, data: { mediaId: media._id, kind, scanStatus: scan } });
});

async function reviewers() {
  return User.find({ active: true, $or: [{ role: "admin" }, { role: { $in: ["teacher", "supervisor"] }, permissions: MANAGE }] }).select("_id").lean();
}

// POST /api/initiatives/:id/entries { attemptId, nonce, method, declaration? }
exports.submitEntry = catchAsync(async (req, res) => {
  const initiative = await loadInitiative(req.params.id);
  const body = req.body || {};
  if (!METHODS.includes(body.method) || !initiative.methods.includes(body.method)) throw new AppError("اختر وسيلة مشاركة متاحة", 400);
  const attempt = await ownAttempt(req, initiative, body.attemptId, body.nonce);
  const student = await participantFor(req.user, initiative, attempt.student);
  const state = assertOpen(initiative);
  if (state.day !== attempt.day) throw new AppError("انتهت صلاحية المحاولة. ابدأ محاولة جديدة", 400, "ATTEMPT_EXPIRED");
  assertConsent(initiative, await consentOf(initiative, student), body.method);

  // مبادرة الفجر: مكان الصلاة أساس درجة الفجر في تقييم اليوم. اختياري حتى تعمل الواجهات القديمة
  // (المشاركة بدون مكان تُقبل وتُحسب 0 في تقييم اليوم)، لكن لو أُرسل يجب أن يكون صحيحًا
  let prayerPlace = null;
  if (initiative.preset === "fajr" && body.prayerPlace !== undefined && body.prayerPlace !== null && body.prayerPlace !== "") {
    if (!FAJR_PLACES.includes(body.prayerPlace)) throw new AppError("اختر أين صليت الفجر", 400);
    prayerPlace = body.prayerPlace;
  }

  let media = null;
  if (body.method === "declaration") {
    if (body.declaration !== true) throw new AppError("أكّد المشاركة بالضغط على خانة التأكيد", 400);
  } else {
    media = attempt.media ? await InitiativeMedia.findById(attempt.media).lean() : null;
    const expected = body.method === "photo" ? "image" : "audio";
    if (!media || media.kind !== expected || media.purgedAt) throw new AppError(body.method === "photo" ? "التقط الصورة أولًا" : "سجّل المقطع الصوتي أولًا", 400);
  }
  if (await InitiativeEntry.exists({ initiative: initiative._id, student: student._id, day: state.day })) {
    throw new AppError("تم تسجيل مشاركة اليوم بالفعل", 409, "ALREADY_SUBMITTED");
  }
  // استهلاك المحاولة ذريًا: نفس الطلب لا يُرسل مرتين
  const now = clock.now();
  const used = await InitiativeAttempt.findOneAndUpdate({ _id: attempt._id, usedAt: null, expiresAt: { $gt: now } }, { usedAt: now });
  if (!used) throw new AppError("تم إرسال هذه المحاولة بالفعل", 409, "ATTEMPT_USED");

  const flags = [];
  if (media) {
    if (await InitiativeMedia.exists({ _id: { $ne: media._id }, sha256: media.sha256 })) flags.push("duplicate_file");
    if (media.aHash) {
      const previous = await InitiativeMedia.find({ _id: { $ne: media._id }, initiative: initiative._id, student: student._id, aHash: { $ne: null } }).select("aHash").lean();
      if (previous.some((p) => L.hamming(p.aHash, media.aHash) <= SIMILAR_DISTANCE)) flags.push("similar_image");
    }
    if (media.scanStatus !== "clean") flags.push("scan_not_clean");
  }
  const status = flags.length ? "flagged" : initiative.autoApprove ? "approved" : "pending";
  let entry;
  try {
    entry = await InitiativeEntry.create({
      initiative: initiative._id, student: student._id, halaqa: student.halaqa || null, day: state.day, method: body.method, prayerPlace,
      media: media?._id || null, attempt: attempt._id, submittedBy: req.user._id, submittedRole: req.user.role,
      submittedAt: now, localMinutes: L.localParts(now, initiative.timezone).minutes, status, flags,
    });
  } catch (error) {
    if (error.code === 11000) throw new AppError("تم تسجيل مشاركة اليوم بالفعل", 409, "ALREADY_SUBMITTED");
    throw error;
  }
  if (status === "approved") {
    require("../utils/automationEngine").emit("initiative.entry_approved", { entry: entry._id, initiative: initiative._id, student: student._id });
    if (initiative.preset === "fajr") await fajrCall.refresh({ initiativeId: initiative._id, halaqaId: entry.halaqa, day: entry.day });
  }
  if (status === "flagged") {
    const list = await reviewers();
    await notify(list.map((u) => ({
      user: u._id, type: "initiative", key: `initiative_flagged:${initiative._id}:${state.day}`,
      title: `مشاركات تحتاج مراجعة في ${initiative.name}`, body: "توجد مشاركة أو أكثر عليها ملاحظات تحتاج مراجعتك.",
      link: `/dashboard/initiatives/${initiative._id}?tab=review`,
    })));
  }
  res.status(201).json({
    success: true,
    message: status === "approved" ? "تم تسجيل مشاركتك. بارك الله فيك" : "تم استلام مشاركتك وستتم مراجعتها",
    data: { id: entry._id, day: entry.day, status: entry.status, method: entry.method, prayerPlace: entry.prayerPlace },
  });
});

// ===== سجل الطالب =====
// GET /api/initiatives/:id/me?student=
exports.mine = catchAsync(async (req, res) => {
  const initiative = await loadInitiative(req.params.id);
  if (initiative.status === "draft") throw new AppError("المبادرة غير موجودة", 404);
  let student;
  if (req.user.role === "student") student = await Student.findOne({ userAccount: req.user._id, active: true }).lean();
  else if (req.user.role === "parent") student = await Student.findOne({ _id: assertObjectId(String(req.query.student || ""), "اختر الابن"), parent: req.user._id, active: true }).lean();
  else throw new AppError("هذه الصفحة للطالب وولي الأمر", 403);
  if (!student) throw new AppError("الطالب غير موجود", 404);
  const eligible = isEligible(initiative, student);
  if (!eligible) throw new AppError("الطالب غير مشارك في هذه المبادرة", 403);
  const now = clock.now();
  const state = L.windowState(initiative, now);
  const [entries, consent] = await Promise.all([
    InitiativeEntry.find({ initiative: initiative._id, student: student._id }).sort("-day").select("day method prayerPlace status reviewReason submittedAt submittedRole").lean(),
    consentOf(initiative, student),
  ]);
  const approvedDays = entries.filter((e) => e.status === "approved").map((e) => e.day);
  const score = L.scoreDays(approvedDays, initiative.points);
  const lastElapsed = state.state === "closed_today" ? state.day : L.addDays(state.day, -1);
  res.json({
    success: true,
    data: {
      student: { id: student._id, name: student.fullName },
      consent: { participate: Boolean(consent?.participate), media: Boolean(consent?.media) },
      canProxy: req.user.role === "parent" ? initiative.allowParentProxy : true,
      today: entries.find((e) => e.day === state.day) || null,
      windowState: state,
      points: score.points, approvedDays: score.days, longestStreak: score.longestStreak,
      currentStreak: L.currentStreak(approvedDays, lastElapsed, state.day),
      history: entries.map((e) => ({ day: e.day, method: e.method, prayerPlace: e.prayerPlace || null, status: e.status, reason: e.status === "rejected" ? e.reviewReason : null, submittedRole: e.submittedRole })),
    },
  });
});

// ===== الترتيب =====
// GET /api/initiatives/:id/leaderboard?range=week|month|all
// ترتيب المبادرة (مشترك بين لوحة الترتيب وترشيح التكريم في الأتمتة) — نفس القواعد المعلنة
async function rankingFor(initiative, range = "all") {
  const now = clock.now();
  const state = L.windowState(initiative, now);
  const todayDay = state.day;
  const period = L.rangeOf(initiative, range, todayDay);
  const windowClosedToday = state.state === "closed_today" || state.state === "ended" || todayDay > initiative.endDay;
  const elapsed = L.elapsedDays(period, todayDay, windowClosedToday);
  const lastElapsedDay = elapsed[elapsed.length - 1] || null;

  const students = await Student.find(eligibleFilter(initiative)).select("fullName halaqa gender").lean();
  const eligibleIds = new Set(students.map((s) => sid(s._id)));
  const entries = period.from <= period.to
    ? await InitiativeEntry.find({ initiative: initiative._id, status: "approved", day: { $gte: period.from, $lte: period.to } })
      .select("student day localMinutes").lean()
    : [];
  const byStudent = new Map();
  entries.filter((e) => eligibleIds.has(sid(e.student))).forEach((e) => {
    const row = byStudent.get(sid(e.student)) || { days: [], minutes: [] };
    row.days.push(e.day);
    if (Number.isInteger(e.localMinutes)) row.minutes.push(e.localMinutes);
    byStudent.set(sid(e.student), row);
  });
  const nameOf = (s) => (initiative.leaderboard?.shortNames !== false ? L.shortName(s.fullName) : s.fullName);
  const ranked = L.rankStudents(
    students.filter((s) => byStudent.has(sid(s._id))).map((s) => ({ student: sid(s._id), name: nameOf(s), ...byStudent.get(sid(s._id)) })),
    { points: initiative.points, lastElapsedDay, todayDay },
  );
  return { now, state, todayDay, period, elapsed, students, entries, ranked };
}

exports.leaderboard = catchAsync(async (req, res) => {
  const initiative = await loadInitiative(req.params.id);
  const access = await viewAccess(req.user, initiative);
  const range = ["week", "month", "all"].includes(req.query.range) ? req.query.range : "all";
  const { period, elapsed, students, entries, ranked } = await rankingFor(initiative, range);
  const strip = (row) => ({ rank: row.rank, name: row.name, points: row.points, approvedDays: row.approvedDays, streak: row.streak });

  // الحلقات المشاركة: نسبة عادلة (الأيام المنقضية فقط × الطلاب المؤهلون فعلًا)
  const halaqaDocs = await Halaqa.find({ _id: { $in: initiative.halaqas } }).select("name").lean();
  const elapsedSet = new Set(elapsed);
  const groups = halaqaDocs.map((h) => {
    const members = students.filter((s) => sid(s.halaqa) === sid(h._id));
    const memberIds = new Set(members.map((s) => sid(s._id)));
    const approved = entries.filter((e) => memberIds.has(sid(e.student)) && elapsedSet.has(e.day)).length;
    return { id: h._id, name: h.name, eligible: members.length, approved };
  });
  const mine = access.students.map((s) => {
    const row = ranked.find((r) => r.student === sid(s._id));
    return { id: s._id, name: s.fullName, rank: row?.rank || null, points: row?.points || 0, streak: row?.streak || 0 };
  });
  res.json({
    success: true,
    data: {
      range, period, elapsedDays: elapsed.length,
      top: ranked.slice(0, 10).map(strip),
      ...(access.manager || access.staff ? { participants: ranked.slice(0, 100).map(strip), participantCount: ranked.length } : { participantCount: ranked.length }),
      halaqas: L.rankHalaqas(groups, elapsed.length),
      mine,
      rules: "الترتيب بالنقاط، ثم الاستمرارية الحالية الأطول، ثم متوسط وقت التسجيل الأبكر، ثم الاسم. نسبة الحلقة = المشاركات المعتمدة ÷ (الطلاب المؤهلين × الأيام المنقضية).",
    },
  });
});

// POST /api/initiatives/:id/board { range } — نشر «لوحة الشرف» (أول 10 من كل حلقة) في غرف الحلقات
// يدوي بس: المسؤول بيدوس الزرار، ونفس الفترة بتحدّث نفس البطاقة بدل رسالة جديدة.
exports.postBoard = catchAsync(async (req, res) => {
  const initiative = await loadInitiative(req.params.id);
  if (initiative.status !== "active") throw new AppError("فعّل المبادرة الأول قبل نشر لوحة الشرف", 400);
  const range = ["week", "month", "all"].includes(req.body?.range) ? req.body.range : "week";
  const { period, students, ranked } = await rankingFor(initiative, range);
  const halaqaOf = new Map(students.map((st) => [sid(st._id), sid(st.halaqa)]));
  const girlsOf = new Map(students.map((st) => [sid(st._id), st.gender === "female"]));
  const halaqaDocs = await Halaqa.find({ _id: { $in: initiative.halaqas } }).select("name").lean();
  const { postToHalaqaRoom } = require("./chatController");
  const sender = { _id: req.user._id, name: req.user.name, role: req.user.role };
  const label = { week: "الأسبوع", month: "الشهر", all: "المبادرة" }[range];
  const posted = [];
  for (const h of halaqaDocs) {
    const rows = ranked.filter((r) => halaqaOf.get(r.student) === sid(h._id) && r.points > 0).slice(0, 10);
    if (!rows.length) continue;
    const girls = rows.filter((r) => girlsOf.get(r.student)).length > rows.length / 2;
    const result = await postToHalaqaRoom({
      halaqaId: h._id, sender, kind: "initiative_board",
      text: `🏅 لوحة شرف ${initiative.name} — ${label}`,
      payload: {
        initiative: initiative.name, range, rangeLabel: label, period, halaqa: h.name, girls,
        top: rows.map((r, i) => ({ rank: i + 1, name: r.name, points: r.points, streak: r.streak })),
      },
      key: `initiative-board-${initiative._id}-${h._id}-${range}-${period.from}`,
    });
    if (result) posted.push({ halaqa: h.name, count: rows.length, updated: result.updated });
  }
  await audit.record(req.user, {
    action: "initiative.board", entity: { type: "initiative", id: initiative._id, label: initiative.name },
    summary: `نشر لوحة شرف ${initiative.name} (${label}) في ${posted.length} غرفة`, meta: { range },
  });
  res.json({ success: true, data: { posted } });
});

// POST /api/initiatives/:id/awards { range, count } — مسودات تكريم لأوائل المبادرة (كل حلقة لوحدها)
// مسودات بس: بتستنى اعتماد ونشر الإدارة من صفحة التكريمات، والتكرار لنفس الطالب ونفس الفترة بيتجاهل.
exports.draftAwards = catchAsync(async (req, res) => {
  const initiative = await loadInitiative(req.params.id);
  const range = ["week", "month", "all"].includes(req.body?.range) ? req.body.range : "all";
  const count = Math.min(10, Math.max(1, Number.parseInt(req.body?.count, 10) || 3));
  const { period, students, ranked } = await rankingFor(initiative, range);
  if (period.from > period.to) throw new AppError("الفترة لسه مابدأتش", 400);
  const halaqaOf = new Map(students.map((st) => [sid(st._id), sid(st.halaqa)]));
  const { systemAward } = require("./awardController").helpers;
  const created = []; const skipped = [];
  for (const h of initiative.halaqas || []) {
    const rows = ranked.filter((r) => halaqaOf.get(r.student) === sid(h) && r.points > 0).slice(0, count);
    for (const [i, r] of rows.entries()) {
      const result = await systemAward({
        type: "initiative", title: `أوائل ${initiative.name}`.slice(0, 80), halaqa: sid(h), from: period.from, to: period.to,
        studentId: r.student, snapshot: { score: r.points, daily: null },
        reason: `المركز ${i + 1} في الحلقة بـ${r.points} نقطة و${r.approvedDays} يوم`, actor: req.user,
        uniqueKey: `initiative:${initiative._id}:${r.student}:${period.from}:${period.to}`,
      });
      (result.award ? created : skipped).push(result.award || result.skipped);
    }
  }
  await audit.record(req.user, {
    action: "initiative.awards", entity: { type: "initiative", id: initiative._id, label: initiative.name },
    summary: `ترشيح ${created.length} تكريم لأوائل ${initiative.name}`, meta: { range, count },
  });
  res.status(201).json({ success: true, data: { created: created.length, skipped: skipped.length } });
});

// ===== المراجعة =====
// GET /api/initiatives/:id/entries?status=&day=
exports.listEntries = catchAsync(async (req, res) => {
  const initiative = await loadInitiative(req.params.id);
  const filter = { initiative: initiative._id };
  if (["approved", "pending", "flagged", "rejected"].includes(req.query.status)) filter.status = req.query.status;
  else if (req.query.status === "review") filter.status = { $in: ["pending", "flagged"] };
  if (typeof req.query.day === "string" && DAY_RE.test(req.query.day)) filter.day = req.query.day;
  const entries = await InitiativeEntry.find(filter).sort({ day: -1, submittedAt: -1 }).limit(300)
    .populate({ path: "student", select: "fullName halaqa", populate: { path: "halaqa", select: "name" } })
    .populate({ path: "media", select: "kind scanStatus purgedAt" })
    .populate({ path: "submittedBy", select: "name" })
    .lean();
  res.json({
    success: true,
    data: entries.map((e) => ({
      id: e._id, day: e.day, method: e.method, prayerPlace: e.prayerPlace || null, status: e.status, flags: e.flags, reviewReason: e.reviewReason || null,
      submittedAt: e.submittedAt, submittedRole: e.submittedRole, submittedBy: e.submittedBy?.name || null,
      student: { id: e.student?._id, name: e.student?.fullName, halaqa: e.student?.halaqa?.name || null },
      media: e.media ? { id: e.media._id, kind: e.media.kind, scanStatus: e.media.scanStatus, purged: Boolean(e.media.purgedAt) } : null,
      history: e.history || [],
    })),
  });
});

// PATCH /api/initiatives/:id/entries/:entryId { status: approved|rejected, reason }
exports.reviewEntry = catchAsync(async (req, res) => {
  const initiative = await loadInitiative(req.params.id);
  const entry = await InitiativeEntry.findOne({ _id: assertObjectId(req.params.entryId, "المشاركة غير صحيحة"), initiative: initiative._id });
  if (!entry) throw new AppError("المشاركة غير موجودة", 404);
  const status = req.body?.status;
  if (!["approved", "rejected"].includes(status)) throw new AppError("اختر اعتماد أو رفض", 400);
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 300) : "";
  if (status === "rejected" && reason.length < 3) throw new AppError("اكتب سبب الرفض", 400);
  const from = entry.status;
  entry.status = status;
  entry.reviewReason = reason || undefined;
  entry.reviewedBy = req.user._id;
  entry.reviewedAt = clock.now();
  entry.history.push({ at: clock.now(), by: req.user._id, byName: req.user.name, from, to: status, reason: reason || undefined });
  await entry.save();
  if (status === "approved" && from !== "approved") require("../utils/automationEngine").emit("initiative.entry_approved", { entry: entry._id, initiative: initiative._id, student: entry.student });
  if (initiative.preset === "fajr" && from !== status) await fajrCall.refresh({ initiativeId: initiative._id, halaqaId: entry.halaqa, day: entry.day });
  const student = await Student.findById(entry.student).select("fullName parent userAccount").lean();
  await audit.record(req.user, {
    action: `initiative.entry_${status}`, entity: { type: "initiative_entry", id: entry._id, label: `${student?.fullName || ""} — ${entry.day}` },
    summary: `${status === "approved" ? "اعتماد" : "رفض"} مشاركة في ${initiative.name}${reason ? `: ${reason}` : ""}`,
    changes: [{ field: "status", from, to: status }],
  });
  if (status === "rejected" && student) {
    const link = `/dashboard/initiatives/${initiative._id}`;
    await notify([student.parent, student.userAccount].filter(Boolean).map((user) => ({
      user, type: "initiative", key: `initiative_rejected:${entry._id}:${entry.history.length}`,
      title: `لم تُعتمد مشاركة ${student.fullName.split(" ")[0]} في ${initiative.name}`,
      body: `يوم ${entry.day}: ${reason}`, link,
    })));
  }
  res.json({ success: true, data: { id: entry._id, status: entry.status, reviewReason: entry.reviewReason || null } });
});

// GET /api/initiatives/:id/media/:mediaId — للمراجعين فقط، بلا تخزين مؤقت
exports.getMedia = catchAsync(async (req, res) => {
  const initiative = await loadInitiative(req.params.id);
  const media = await InitiativeMedia.findOne({ _id: assertObjectId(req.params.mediaId, "الملف غير صحيح"), initiative: initiative._id }).lean();
  if (!media) throw new AppError("الملف غير موجود", 404);
  if (media.purgedAt) throw new AppError("انتهت مدة الاحتفاظ بالملف أو تم حذفه", 410, "FILE_PURGED");
  if (media.scanStatus !== "clean") throw new AppError("لم يكتمل فحص أمان الملف بعد", 409, "SCAN_PENDING");
  if (!storage.enabled() || !(await storage.exists(media.storageKey))) throw new AppError("الملف غير متاح حاليًا", 404);
  res.set({
    "Content-Type": media.mime,
    "Content-Length": String(media.size),
    "Content-Disposition": "inline",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  const stream = storage.openRead(media.storageKey);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
});
module.exports.rankingFor = rankingFor;
