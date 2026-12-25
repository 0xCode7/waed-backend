// التكريم: الترشيح التلقائي من بيانات الجلسات المكتملة + الاختيار اليدوي + الاعتماد قبل النشر.
// الإدارة أو من لديه صلاحية student_affairs. ولي الأمر والطالب يرون المنشور الخاص بهم فقط.
const Award = require("../models/awardModel");
const Halaqa = require("../models/halaqaModel");
const HalaqaReport = require("../models/halaqaReportModel");
const FollowUp = require("../models/studentFollowUpModel");
const Homework = require("../models/homeworkModel");
const Student = require("../models/studentModel");
const { today } = require("../utils/dates");
const Setting = require("../models/settingModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const audit = require("../utils/audit");
const { notify } = require("../utils/notify");
const { assertObjectId } = require("../utils/validation");
const { assertDay, daysBetween } = require("../utils/dates");
const { escapeRegex } = require("../utils/accounts");
const {
  DEFAULT_CRITERIA, CRITERIA_LABELS, normalizeCriteria, scoreGroup, rank,
} = require("../utils/awardScoring");
const { rankFirstAttendees } = require("../utils/firstAttendee");

const SETTING_KEY = "awards.criteria";
const TYPE_TITLES = { halaqa_knight: "فارس الحلقة", month_knight: "فارس الشهر", first_attendee: "أول الحاضرين", custom: "تكريم" };
const TEMPLATE_SETTING_KEY = "awards.templates";
const DEFAULT_TEMPLATES = { male: { id: "classic", palette: "teal" }, female: { id: "classic", palette: "teal" } };
const STATUS_LABELS = { draft: "مسودة", approved: "معتمد", published: "منشور", cancelled: "ملغى" };

async function loadCriteria() {
  const doc = await Setting.findOne({ key: SETTING_KEY }).lean();
  try {
    return normalizeCriteria(doc?.value || DEFAULT_CRITERIA);
  } catch {
    return normalizeCriteria(DEFAULT_CRITERIA);
  }
}

const lastDayOfMonth = (day) => {
  const [y, m] = day.split("-").map(Number);
  return `${day.slice(0, 8)}${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};

function parseRequest(body = {}) {
  const type = body.type;
  if (!Award.AWARD_TYPES.includes(type)) throw new AppError("نوع التكريم غير صحيح", 400);
  const from = assertDay(body.from, "تاريخ بداية الفترة غير صحيح");
  const to = assertDay(body.to, "تاريخ نهاية الفترة غير صحيح");
  if (from > to) throw new AppError("بداية الفترة يجب أن تكون قبل نهايتها", 400);
  if (daysBetween(from, to) > 366) throw new AppError("الفترة أطول من المسموح (سنة)", 400);
  if (type === "month_knight" && (!from.endsWith("-01") || to !== lastDayOfMonth(from))) {
    throw new AppError("فارس الشهر يكون لشهر ميلادي كامل (من أول الشهر لآخره)", 400);
  }
  const halaqa = body.halaqa ? assertObjectId(String(body.halaqa), "الحلقة غير صحيحة") : null;
  if (type === "halaqa_knight" && !halaqa) throw new AppError("اختر الحلقة", 400);
  return { type, from, to, halaqa };
}

// ترشيح حلقة واحدة من الجلسات المكتملة فقط
async function scoreHalaqa(halaqa, from, to, criteria) {
  const sessions = await HalaqaReport.find({ halaqa: halaqa._id, day: { $gte: from, $lte: to }, status: { $ne: "open" } }).select("_id").lean();
  const sessionIds = sessions.map((s) => s._id);
  const [records, homework, current] = await Promise.all([
    sessionIds.length ? FollowUp.find({ report: { $in: sessionIds } }).select("student attendance memorization review overallGrade").lean() : [],
    Homework.find({ halaqa: halaqa._id, dueDay: { $gte: from, $lte: to }, status: { $in: ["done", "partial", "not_done"] } }).select("student status").lean(),
    Student.find({ halaqa: halaqa._id, active: true }).select("_id").lean(),
  ]);
  const ids = [...new Set([...current.map((s) => String(s._id)), ...records.map((r) => String(r.student))])];
  const students = await Student.find({ _id: { $in: ids }, active: true }).select("fullName").lean();
  const group = (items) => items.reduce((map, item) => {
    const key = String(item.student);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
    return map;
  }, new Map());
  return scoreGroup(
    students.map((s) => ({ id: String(s._id), name: s.fullName, halaqa: { id: String(halaqa._id), name: halaqa.name } })),
    group(records), group(homework), criteria,
  ).map((candidate) => ({ ...candidate, sessions: sessionIds.length }));
}

// أول الحاضرين: الجلسات المكتملة بتسجيل وصول فردي فقط، والوصول الموثّق (arrivedAt) مع حضور أو تأخر
async function firstAttendeeFor(halaqas, from, to) {
  const sessions = await HalaqaReport.find({ halaqa: { $in: halaqas.map((h) => h._id) }, day: { $gte: from, $lte: to }, status: "completed", attendanceMethod: "individual_arrival" }).select("_id halaqa").lean();
  const arrivals = sessions.length ? await FollowUp.find({ report: { $in: sessions.map((s) => s._id) }, arrivedAt: { $exists: true }, attendance: { $in: ["present", "late"] } }).select("report student arrivedAt").lean() : [];
  const ids = [...new Set([...(await Student.find({ halaqa: { $in: halaqas.map((h) => h._id) }, active: true }).distinct("_id")).map(String), ...arrivals.map((a) => String(a.student))])];
  const students = await Student.find({ _id: { $in: ids }, active: true }).select("fullName halaqa").lean();
  const names = new Map(halaqas.map((h) => [String(h._id), h.name]));
  return rankFirstAttendees(
    students.map((s) => ({ id: String(s._id), name: s.fullName, halaqa: s.halaqa ? { id: String(s.halaqa), name: names.get(String(s.halaqa)) || null } : null })),
    sessions.map((s) => ({ id: s._id })),
    arrivals.map((a) => ({ session: a.report, student: a.student, arrivedAt: a.arrivedAt })),
  );
}

async function nominate({ type, from, to, halaqa }) {
  const criteria = await loadCriteria();
  let halaqas;
  if (halaqa) {
    const doc = await Halaqa.findById(halaqa).select("name").lean();
    if (!doc) throw new AppError("الحلقة غير موجودة", 404);
    halaqas = [doc];
  } else {
    halaqas = await Halaqa.find({ active: true }).select("name").lean();
  }
  if (type === "first_attendee") return { type, period: { from, to }, halaqa, criteria: null, method: "verified_arrival", ...(await firstAttendeeFor(halaqas, from, to)) };
  const all = (await Promise.all(halaqas.map((h) => scoreHalaqa(h, from, to, criteria)))).flat();
  // على مستوى المركز: الطالب يظهر مرة واحدة (أفضل نتيجة له لو انتقل بين حلقات)
  const best = new Map();
  all.forEach((c) => {
    const prev = best.get(c.student.id);
    if (!prev || (c.score ?? -1) > (prev.score ?? -1)) best.set(c.student.id, c);
  });
  const ranked = rank([...best.values()]);
  return { type, period: { from, to }, halaqa, criteria, ...ranked };
}

const snapshotOf = (candidate) => (candidate ? {
  score: candidate.score, rank: candidate.rank ?? null, tie: Boolean(candidate.tie),
  breakdown: candidate.breakdown, reasons: candidate.reasons, metrics: candidate.metrics,
  eligible: candidate.eligible, ineligibleReason: candidate.ineligibleReason,
} : null);

const uniqueKeyOf = (type, halaqa, from, to) => (type === "custom" ? undefined : `${type}:${halaqa || "center"}:${from}:${to}`);

const serialize = (award) => ({
  id: award._id,
  type: award.type,
  title: award.title,
  halaqa: award.halaqa?._id ? { id: award.halaqa._id, name: award.halaqa.name } : null,
  period: award.period,
  // gender/photoVersion لتصميم الكارت (فارس/نجمة) وجلب الصورة؛ مكان الصورة نفسه لا يُرسل أبدًا
  student: award.student?._id ? { id: award.student._id, fullName: award.student.fullName, gender: award.student.gender || null, photoVersion: award.student.photoVersion || null } : null,
  method: award.method,
  scoreSnapshot: award.scoreSnapshot,
  reason: award.reason || null,
  status: award.status,
  statusLabel: STATUS_LABELS[award.status],
  template: award.template,
  approvedAt: award.approvedAt || null,
  publishedAt: award.publishedAt || null,
  cancelledAt: award.cancelledAt || null,
  cancelReason: award.cancelReason || null,
  history: award.history,
  createdAt: award.createdAt,
});

// ولي الأمر/الطالب: allowlist فقط (بدون درجات المنافسة أو الأسباب الداخلية أو سجل العمليات)
const serializeMine = (award) => ({
  id: award._id,
  type: award.type,
  title: award.title,
  halaqa: award.halaqa?.name || null,
  period: award.period,
  student: { id: award.student._id, fullName: award.student.fullName, gender: award.student.gender || null, photoVersion: award.student.photoVersion || null },
  template: { id: award.template?.id, palette: award.template?.palette, texts: award.template?.texts || {} },
  publishedAt: award.publishedAt,
});

const POPULATE = [{ path: "student", select: "fullName gender photoVersion parent userAccount active" }, { path: "halaqa", select: "name" }];

async function loadAward(id) {
  const award = await Award.findById(assertObjectId(id, "التكريم غير موجود")).populate(POPULATE);
  if (!award) throw new AppError("التكريم غير موجود", 404);
  return award;
}

const pushHistory = (award, user, action, note) => award.history.push({ by: user._id, byName: user.name, action, note });

function parseTemplate(input, current = {}) {
  if (input === undefined) return undefined;
  if (!input || typeof input !== "object") throw new AppError("بيانات التصميم غير صحيحة", 400);
  const result = { id: current.id || "classic", palette: current.palette || "teal", texts: { ...(current.texts || {}) } };
  if (input.id !== undefined) {
    if (!Award.TEMPLATE_IDS.includes(input.id)) throw new AppError("القالب غير صحيح", 400);
    result.id = input.id;
  }
  if (input.palette !== undefined) {
    if (!Award.PALETTES.includes(input.palette)) throw new AppError("الألوان غير مسموحة", 400);
    result.palette = input.palette;
  }
  if (input.texts !== undefined) {
    const limits = { headline: 60, body: 220, footer: 80 };
    Object.entries(limits).forEach(([key, max]) => {
      const value = input.texts?.[key];
      if (value === undefined) return;
      if (value !== null && typeof value !== "string") throw new AppError("نص التصميم غير صحيح", 400);
      const text = (value || "").trim();
      if (text.length > max) throw new AppError(`النص أطول من ${max} حرفًا`, 400);
      result.texts[key] = text || undefined;
    });
  }
  return result;
}

const cleanText = (value, max, label) => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new AppError(`${label} غير صحيح`, 400);
  const text = value.trim();
  if (text.length > max) throw new AppError(`${label} أطول من ${max} حرفًا`, 400);
  return text || undefined;
};

// ===== قوالب التكريم الافتراضية للبنين والبنات =====
async function loadTemplates() {
  const doc = await Setting.findOne({ key: TEMPLATE_SETTING_KEY }).lean();
  const value = doc?.value || {};
  const pick = (g) => ({
    id: Award.TEMPLATE_IDS.includes(value[g]?.id) ? value[g].id : DEFAULT_TEMPLATES[g].id,
    palette: Award.PALETTES.includes(value[g]?.palette) ? value[g].palette : DEFAULT_TEMPLATES[g].palette,
  });
  return { male: pick("male"), female: pick("female") };
}

// GET /api/awards/template-settings
exports.getTemplateSettings = catchAsync(async (req, res) => {
  res.json({ success: true, data: { ...(await loadTemplates()), templates: Award.TEMPLATE_IDS, palettes: Award.PALETTES } });
});

// PUT /api/awards/template-settings { male: { id, palette }, female: { id, palette } }
exports.updateTemplateSettings = catchAsync(async (req, res) => {
  const before = await loadTemplates();
  const value = {};
  for (const g of ["male", "female"]) {
    const input = req.body?.[g] || {};
    if (!Award.TEMPLATE_IDS.includes(input.id)) throw new AppError("القالب غير صحيح", 400);
    if (!Award.PALETTES.includes(input.palette)) throw new AppError("الألوان غير مسموحة", 400);
    value[g] = { id: input.id, palette: input.palette };
  }
  await Setting.findOneAndUpdate({ key: TEMPLATE_SETTING_KEY }, { value, updatedBy: req.user._id }, { upsert: true });
  await audit.record(req.user, { action: "award.templates", entity: { type: "setting", label: "قوالب التكريم" }, summary: "تعديل قوالب التكريم الافتراضية للبنين والبنات", changes: audit.diff(before, value, ["male", "female"]) });
  res.json({ success: true, message: "تم حفظ القوالب", data: { ...value, templates: Award.TEMPLATE_IDS, palettes: Award.PALETTES } });
});

// GET /api/awards/criteria
exports.getCriteria = catchAsync(async (req, res) => {
  res.json({ success: true, data: { ...(await loadCriteria()), defaults: DEFAULT_CRITERIA, labels: CRITERIA_LABELS } });
});

// PUT /api/awards/criteria { weights, minSessions }
exports.updateCriteria = catchAsync(async (req, res) => {
  let value;
  try {
    value = normalizeCriteria(req.body || {});
  } catch (error) {
    throw new AppError(error.message, 400);
  }
  const before = await loadCriteria();
  await Setting.findOneAndUpdate({ key: SETTING_KEY }, { value, updatedBy: req.user._id }, { upsert: true });
  await audit.record(req.user, {
    action: "award.criteria", entity: { type: "setting", label: "معايير التكريم" },
    summary: "تعديل معايير وأوزان الترشيح للتكريم",
    changes: audit.diff(before, value, ["weights", "minSessions"]),
  });
  res.json({ success: true, message: "تم حفظ المعايير", data: { ...value, defaults: DEFAULT_CRITERIA, labels: CRITERIA_LABELS } });
});

// GET /api/awards/halaqas — قائمة الحلقات النشطة للاختيار
exports.listHalaqas = catchAsync(async (req, res) => {
  const items = await Halaqa.find({ active: true }).select("name").sort("name").lean();
  res.json({ success: true, data: items.map((h) => ({ id: h._id, name: h.name })) });
});

// GET /api/awards/students?q=&halaqa= — للاختيار اليدوي
exports.searchStudents = catchAsync(async (req, res) => {
  const filter = { active: true };
  if (req.query.halaqa) filter.halaqa = assertObjectId(String(req.query.halaqa), "الحلقة غير صحيحة");
  if (req.query.student) filter.student = assertObjectId(String(req.query.student), "الطالب غير صحيح");
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 60) : "";
  if (q) filter.fullName = { $regex: escapeRegex(q), $options: "i" };
  const items = await Student.find(filter).select("fullName halaqa").populate("halaqa", "name").sort("fullName").limit(300).lean();
  res.json({ success: true, data: items.map((s) => ({ id: s._id, fullName: s.fullName, halaqa: s.halaqa?.name || null })) });
});

// POST /api/awards/nominations { type, halaqa?, from, to } — ترشيح محسوب (لا يُحفظ)
exports.nominations = catchAsync(async (req, res) => {
  const request = parseRequest(req.body);
  if (request.type === "custom") throw new AppError("التكريم المخصص يكون باختيار يدوي", 400);
  res.json({ success: true, data: await nominate(request) });
});

// POST /api/awards { type, halaqa?, from, to, studentId, method, title?, reason?, template? } → مسودة
exports.createAward = catchAsync(async (req, res) => {
  const body = req.body || {};
  const { type, from, to, halaqa } = parseRequest(body);
  const method = body.method === "manual" || type === "custom" ? "manual" : "auto";
  const studentId = assertObjectId(String(body.studentId || ""), "اختر الطالب");
  const student = await Student.findOne({ _id: studentId, active: true }).select("fullName halaqa gender").lean();
  if (!student) throw new AppError("الطالب غير موجود أو غير نشط", 404);
  const title = cleanText(body.title, 80, "عنوان التكريم") || (type === "custom" ? null : TYPE_TITLES[type]);
  if (!title) throw new AppError("اكتب عنوان التكريم المخصص", 400);
  const reason = cleanText(body.reason, 300, "سبب الاختيار");

  let snapshot = null;
  if (type !== "custom") {
    const result = await nominate({ type, from, to, halaqa });
    const candidate = [...result.candidates, ...result.ineligible].find((c) => c.student.id === String(studentId));
    if (method === "auto") {
      if (!candidate || !candidate.eligible) throw new AppError("الطالب ليس ضمن المرشحين المؤهلين لهذه الفترة", 400);
    } else if (!reason) {
      throw new AppError("اكتب سبب الاختيار اليدوي", 400);
    }
    snapshot = snapshotOf(candidate);
  }

  const award = new Award({
    type, title, halaqa, period: { from, to }, student: studentId, method, scoreSnapshot: snapshot, reason,
    uniqueKey: uniqueKeyOf(type, halaqa, from, to),
    // بدون تصميم صريح: قالب الإدارة الافتراضي حسب نوع الطالب (بنين/بنات)
    template: parseTemplate(body.template, {}) || (await loadTemplates())[student.gender === "female" ? "female" : "male"],
    createdBy: req.user._id,
  });
  pushHistory(award, req.user, "create", method === "auto" ? "ترشيح تلقائي" : "اختيار يدوي");
  try {
    await award.save();
  } catch (error) {
    if (error.code === 11000) throw new AppError("يوجد تكريم من نفس النوع لنفس الحلقة والفترة. ألغِ السابق أولًا إن أردت تغييره.", 409);
    throw error;
  }
  await award.populate(POPULATE);
  await audit.record(req.user, {
    action: "award.create", entity: { type: "award", id: award._id, label: `${title} — ${student.fullName}` },
    summary: `إنشاء ${title} (${method === "auto" ? "ترشيح تلقائي" : "اختيار يدوي"}) للفترة ${from} → ${to}`,
    meta: { type, halaqa, score: snapshot?.score ?? null },
  });
  res.status(201).json({ success: true, message: "تم حفظ التكريم كمسودة", data: serialize(award) });
});

// GET /api/awards?type=&status=&halaqa=&student=&from=&to=
exports.listAwards = catchAsync(async (req, res) => {
  const filter = {};
  if (Award.AWARD_TYPES.includes(req.query.type)) filter.type = req.query.type;
  if (Award.AWARD_STATUSES.includes(req.query.status)) filter.status = req.query.status;
  if (req.query.halaqa) filter.halaqa = assertObjectId(String(req.query.halaqa), "الحلقة غير صحيحة");
  if (req.query.student) filter.student = assertObjectId(String(req.query.student), "الطالب غير صحيح");
  if (req.query.from) filter["period.to"] = { $gte: assertDay(req.query.from) };
  if (req.query.to) filter["period.from"] = { $lte: assertDay(req.query.to) };
  const items = await Award.find(filter).populate(POPULATE).sort("-createdAt").limit(200);
  res.json({ success: true, results: items.length, data: items.map(serialize) });
});

// PATCH /api/awards/:id { title?, reason?, template? } — قبل النشر فقط
exports.updateAward = catchAsync(async (req, res) => {
  const award = await loadAward(req.params.id);
  if (!["draft", "approved"].includes(award.status)) throw new AppError("لا يمكن تعديل تكريم منشور أو ملغى", 400);
  const body = req.body || {};
  const before = { title: award.title, reason: award.reason, template: award.template?.toObject?.() || award.template };
  if (body.title !== undefined || body.reason !== undefined) {
    if (award.status !== "draft") throw new AppError("العنوان والسبب يُعدّلان في المسودة فقط", 400);
    const title = cleanText(body.title, 80, "عنوان التكريم");
    if (body.title !== undefined && !title) throw new AppError("العنوان مطلوب", 400);
    if (title) award.title = title;
    if (body.reason !== undefined) award.reason = cleanText(body.reason, 300, "سبب الاختيار");
  }
  const template = parseTemplate(body.template, award.template?.toObject?.() || {});
  if (template) award.template = template;
  pushHistory(award, req.user, "update");
  await award.save();
  await audit.record(req.user, {
    action: "award.update", entity: { type: "award", id: award._id, label: award.title },
    summary: "تعديل التكريم أو تصميمه",
    changes: audit.diff(before, { title: award.title, reason: award.reason, template: award.template?.toObject?.() }, ["title", "reason", "template"]),
  });
  res.json({ success: true, message: "تم الحفظ", data: serialize(award) });
});

// POST /api/awards/:id/approve
exports.approveAward = catchAsync(async (req, res) => {
  const award = await loadAward(req.params.id);
  if (award.status !== "draft") throw new AppError("الاعتماد يكون للمسودة فقط", 400);
  if (!award.student?.active) throw new AppError("الطالب غير نشط", 400);
  Object.assign(award, { status: "approved", approvedBy: req.user._id, approvedAt: new Date() });
  pushHistory(award, req.user, "approve");
  await award.save();
  await audit.record(req.user, {
    action: "award.approve", entity: { type: "award", id: award._id, label: `${award.title} — ${award.student.fullName}` },
    summary: `اعتماد ${award.title}`,
  });
  res.json({ success: true, message: "تم اعتماد التكريم", data: serialize(award) });
});

// POST /api/awards/:id/publish — للمعتمد فقط؛ إشعار ولي الأمر وحساب الطالب داخل المنصة
exports.publishAward = catchAsync(async (req, res) => {
  const award = await loadAward(req.params.id);
  if (award.status !== "approved") throw new AppError("اعتمد التكريم أولًا قبل النشر", 400);
  if (!award.student?.active) throw new AppError("الطالب غير نشط", 400);
  Object.assign(award, { status: "published", publishedBy: req.user._id, publishedAt: new Date() });
  pushHistory(award, req.user, "publish");
  await award.save();
  await notifyPublished(award, award.student);
  await audit.record(req.user, {
    action: "award.publish", entity: { type: "award", id: award._id, label: `${award.title} — ${award.student.fullName}` },
    summary: `نشر ${award.title} لولي الأمر والطالب`,
  });
  res.json({ success: true, message: "تم نشر التكريم لولي الأمر والطالب", data: serialize(award) });
});

// إشعار ولي الأمر والطالب بتكريم منشور (مشترك بين النشر اليدوي والأتمتة) + حدث للأتمتة
async function notifyPublished(award, student) {
  const name = student.fullName.split(" ")[0];
  const id = String(student._id);
  await notify([
    {
      user: student.parent, type: "award", key: `award:${award._id}:parent`,
      title: `تكريم جديد لـ${name} 🏅`, body: `حصل ${name} على «${award.title}». مبارك!`, link: `/dashboard/children/${id}`,
    },
    student.userAccount && {
      user: student.userAccount, type: "award", key: `award:${award._id}:student`,
      title: "مبارك! حصلت على تكريم 🏅", body: `حصلت على «${award.title}».`, link: "/dashboard",
    },
  ].filter(Boolean));
  if (award.type === "month_knight") {
    await require("../utils/monthlyKnights").postRoomCard(award.halaqa?._id || award.halaqa, award.period.from, award.period.to);
  }
  require("../utils/automationEngine").emit("award.published", { award: award._id, student: student._id, halaqa: award.halaqa?._id || award.halaqa, type: award.type });
}

// تكريم من محرك الأتمتة: مسودة تنتظر الاعتماد افتراضيًا، أو منشور إذا فُعّل ذلك صراحة في القاعدة.
// uniqueKey يمنع التكرار مع إعادة المحاولة أو تكرار الحدث (نفس قيد التكريم اليدوي).
async function systemAward({ type, title, halaqa = null, from, to, studentId, snapshot = null, reason, actor, publish = false, uniqueKey }) {
  const student = await Student.findOne({ _id: studentId, active: true }).select("fullName gender parent userAccount active").lean();
  if (!student) return { skipped: "student_inactive" };
  const templates = await loadTemplates();
  const award = new Award({
    type, title, halaqa, period: { from, to }, student: studentId, method: "auto", scoreSnapshot: snapshot, reason,
    nominationSource: type === "initiative" ? "initiative" : "points_rule",
    uniqueKey: uniqueKey ?? uniqueKeyOf(type, halaqa, from, to),
    template: templates[student.gender === "female" ? "female" : "male"], createdBy: actor._id,
  });
  const system = { _id: actor._id, name: "محرك الأتمتة" };
  pushHistory(award, system, "create", "ترشيح من قاعدة أتمتة");
  try { await award.save(); } catch (error) { if (error.code === 11000) return { skipped: "duplicate" }; throw error; }
  if (publish) {
    const now = new Date();
    Object.assign(award, { status: "published", approvedBy: actor._id, approvedAt: now, publishedBy: actor._id, publishedAt: now });
    pushHistory(award, system, "approve", "منح تلقائي مُفعّل صراحة في القاعدة");
    pushHistory(award, system, "publish");
    await award.save();
    await notifyPublished(award, student);
  }
  return { award: String(award._id), status: award.status, student: student.fullName };
}

// POST /api/awards/:id/cancel { reason } — لا حذف؛ الملغى يختفي من ولي الأمر ويسمح بتكريم بديل
exports.cancelAward = catchAsync(async (req, res) => {
  const award = await loadAward(req.params.id);
  if (award.status === "cancelled") throw new AppError("التكريم ملغى بالفعل", 400);
  const reason = cleanText(req.body?.reason, 300, "سبب الإلغاء");
  if (!reason) throw new AppError("اكتب سبب الإلغاء", 400);
  const from = award.status;
  Object.assign(award, { status: "cancelled", cancelledBy: req.user._id, cancelledAt: new Date(), cancelReason: reason, uniqueKey: undefined });
  pushHistory(award, req.user, "cancel", reason);
  await award.save();
  await audit.record(req.user, {
    action: "award.cancel", entity: { type: "award", id: award._id, label: `${award.title} — ${award.student?.fullName || ""}` },
    summary: `إلغاء ${award.title}: ${reason}`, changes: [{ field: "status", from, to: "cancelled" }],
  });
  res.json({ success: true, message: "تم إلغاء التكريم", data: serialize(award) });
});

// GET /api/awards/mine?student= — ولي الأمر لأبنائه، والطالب لنفسه (المنشور فقط)
exports.myAwards = catchAsync(async (req, res) => {
  let students;
  if (req.user.role === "parent") {
    const filter = { parent: req.user._id, active: true };
    if (req.query.student) filter._id = assertObjectId(String(req.query.student), "الطالب غير صحيح");
    students = await Student.find(filter).select("_id").lean();
  } else {
    students = await Student.find({ userAccount: req.user._id, active: true }).select("_id").lean();
  }
  const items = students.length
    ? await Award.find({ student: { $in: students.map((s) => s._id) }, status: "published" }).populate(POPULATE).sort("-publishedAt").limit(100)
    : [];
  res.json({ success: true, data: items.map(serializeMine) });
});

// POST /api/awards/monthly { month: "YYYY-MM", halaqa?, count? } — ترشيح فرسان/نجمات الشهر من تقييم اليوم (مسودات)
exports.generateMonthly = catchAsync(async (req, res) => {
  const month = String(req.body?.month || "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new AppError("اختر الشهر", 400);
  const count = req.body?.count === undefined ? undefined : Number(req.body.count);
  if (count !== undefined && (!Number.isInteger(count) || count < 1 || count > 10)) throw new AppError("عدد الفرسان من 1 إلى 10", 400);
  const halaqaIds = req.body?.halaqa ? [assertObjectId(String(req.body.halaqa), "الحلقة غير صحيحة")] : undefined;
  const result = await require("../utils/monthlyKnights").generate({ month, halaqaIds, count, actor: req.user });
  await audit.record(req.user, {
    action: "award.monthly_generate", entity: { type: "award", label: `فرسان شهر ${month}` },
    summary: `ترشيح فرسان/نجمات شهر ${month}: ${result.created.length} ترشيح`,
  });
  res.json({ success: true, message: result.created.length ? `تم إنشاء ${result.created.length} ترشيح (مسودة تنتظر الاعتماد)` : "مفيش ترشيحات جديدة للشهر ده", data: result });
});

// GET /api/awards/month-overview?month=YYYY-MM&halaqa= — تقرير الإدارة الشهري لكل حلقة:
// متوسط تقييم اليوم، مرات «فارس اليوم»، الفجر، التأخير، وهل اترشح/اتكرم فارس الشهر.
// القوائم الجاهزة: مين ماخدش فارس ولا مرة، ومين بيتأخر بشكل متكرر.
exports.monthOverview = catchAsync(async (req, res) => {
  const month = String(req.query.month || "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new AppError("اختر الشهر", 400);
  const knights = require("../utils/monthlyKnights");
  const monthStats = require("../utils/monthStats");
  const { from, to } = knights.monthRange(month);
  const filter = { active: true, program: null, ...(req.query.halaqa ? { _id: assertObjectId(String(req.query.halaqa), "الحلقة غير صحيحة") } : {}) };
  const halaqas = await Halaqa.find(filter).select("name").sort("name").lean();
  const stats = await monthStats.statsFor(halaqas.map((h) => h._id), from, to, { todayDay: today() });
  const studentIds = [...stats.values()].flatMap((g) => [...g.students.keys()]);
  const [students, awards] = await Promise.all([
    Student.find({ _id: { $in: studentIds }, active: true }).select("fullName gender halaqa").lean(),
    Award.find({ type: "month_knight", "period.from": from, "period.to": to, status: { $ne: "cancelled" } }).select("student status halaqa").lean(),
  ]);
  const byId = new Map(students.map((s) => [String(s._id), s]));
  const awardBy = new Map(awards.map((a) => [`${a.halaqa}:${a.student}`, a.status]));
  const data = halaqas.map((halaqa) => {
    const group = stats.get(String(halaqa._id));
    const rows = [...(group?.students || new Map()).entries()]
      .filter(([id]) => byId.has(id))
      .map(([id, summary]) => ({
        student: { _id: id, name: byId.get(id).fullName, gender: byId.get(id).gender || null },
        sessions: summary.sessions, attended: summary.attended, absent: summary.absent, excused: summary.excused,
        daily: summary.daily, knights: summary.knights, fajr: summary.fajr, late: summary.late,
        chronicLate: monthStats.chronicLate(summary),
        monthKnight: awardBy.get(`${halaqa._id}:${id}`) || null,
      }))
      .sort((a, b) => (b.daily.average ?? -1) - (a.daily.average ?? -1));
    return {
      halaqa: { _id: halaqa._id, name: halaqa.name }, sessions: group?.sessions || 0, students: rows,
      noKnight: rows.filter((r) => r.attended > 0 && r.knights === 0).map((r) => r.student._id),
      chronicLate: rows.filter((r) => r.chronicLate).map((r) => r.student._id),
    };
  });
  res.json({ success: true, data: { month, from, to, label: knights.monthLabel(from), halaqas: data } });
});

module.exports.helpers = { nominate, loadCriteria, lastDayOfMonth, systemAward, uniqueKeyOf };
