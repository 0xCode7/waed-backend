// الجلسات التعليمية: فتح الجلسة، الحضور الجماعي، متابعة كل طالب، الواجبات، وإنهاء الجلسة.
// الصلاحيات كلها هنا في الـBackend:
// - القراءة: الإدارة، ومعلم الحلقة الحالي، ومشرفها الحالي.
// - التعديل: منشئ التقرير المعلم فقط؛ الإدارة لا تغيّر تقرير المعلم أو تقييماته.
const mongoose = require("mongoose");
const HalaqaReport = require("../models/halaqaReportModel");
const FollowUp = require("../models/studentFollowUpModel");
const Student = require("../models/studentModel");
const Homework = require("../models/homeworkModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { assertObjectId } = require("../utils/validation");
const { canAccessHalaqa, halaqaFieldScope } = require("../utils/scope");
const { effectiveDays } = require("../utils/schedule");
const { ayahCount } = require("../utils/quran");
const { notify, notifySessionCompleted } = require("../utils/notify");
const scoring = require("../utils/reportScoring");
const automation = require("../utils/automationEngine");
const { enrolledStudentIds, parseMeetingLink } = require("../utils/enrollment");
const {
  today, assertDay, dateFromDay, addDays, daysBetween, weekdayOf, dayOf,
} = require("../utils/dates");
const {
  ATTENDED, assertAttendance, parseGrade, parsePortion, parseNote, parseMistakeLog, sessionDay,
} = require("../utils/education");
const daily = require("../utils/dailyEvaluation");
const sessionReport = require("../utils/sessionReport");
const { postToHalaqaRoom } = require("./chatController");
const incidents = require("../utils/studentIncidents");
const { Initiative, InitiativeEntry } = require("../models/initiativeModel");
const audit = require("../utils/audit");
const reportReview = require("../utils/reportReview");
const knights = require("../utils/halaqaKnight");
const arrivals = require("../utils/arrivals");
const firstAttendees = require("../utils/firstAttendeesPost");
const Halaqa = require("../models/halaqaModel");

const { HOMEWORK_TYPES, HOMEWORK_STATUSES } = Homework;
const editWindowDays = () => Number(process.env.TEACHER_EDIT_WINDOW_DAYS) || 7;
const MAX_ROSTER = 300;

const NOT_FOUND = "الجلسة غير موجودة أو ليست ضمن صلاحياتك";

async function loadSession(user, id) {
  const session = await HalaqaReport.findById(assertObjectId(id));
  if (!session) throw new AppError(NOT_FOUND, 404);
  const halaqa = await canAccessHalaqa(user, session.halaqa);
  if (!halaqa) throw new AppError(NOT_FOUND, 404);
  return { session, halaqa };
}

// هل يستطيع المستخدم تعديل هذه الجلسة؟ مع السبب للعرض في الواجهة
function editAccess(user, session, halaqa) {
  if (user.role === "admin") {
    return String(session.createdBy || "") === String(user._id)
      ? { canEdit: true }
      : { canEdit: false, reason: "تقرير المعلم للعرض فقط؛ اطلب تصحيحه من صاحبه" };
  }
  if (user.role !== "teacher") return { canEdit: false, reason: "عرض فقط" };
  if (String(halaqa.teacher) !== String(user._id) || String(session.teacher) !== String(user._id)) {
    return { canEdit: false, reason: "هذه الجلسة سجّلها معلم آخر" };
  }
  if (daysBetween(sessionDay(session), today()) > editWindowDays()) {
    return { canEdit: false, reason: `مرّ أكثر من ${editWindowDays()} أيام على الجلسة. التعديل الآن من الإدارة فقط` };
  }
  return { canEdit: true };
}

function assertCanEdit(user, session, halaqa) {
  const access = editAccess(user, session, halaqa);
  if (!access.canEdit) throw new AppError(access.reason, 403);
}

// طلاب الجلسة: طلاب الحلقة النشطون حاليًا + أي طالب له سجل في الجلسة (حتى لو انتقل بعدها)
async function rosterFor(session) {
  const [withRecords, enrolled] = await Promise.all([
    FollowUp.distinct("student", { report: session._id }),
    enrolledStudentIds([session.halaqa]),
  ]);
  const enrolledSet = new Set(enrolled.map(String));
  const students = await Student.find({
    $or: [{ halaqa: session.halaqa, active: true }, { _id: { $in: [...withRecords, ...enrolled] } }],
  }).select("fullName level memorizedJuz halaqa active gender photoVersion").sort("fullName").limit(MAX_ROSTER).lean();
  return students.map((student) => ({
    ...student,
    inHalaqa: student.active && (String(student.halaqa) === String(session.halaqa) || enrolledSet.has(String(student._id))),
  }));
}

async function assertRosterStudent(session, studentId) {
  const id = assertObjectId(studentId, "الطالب غير صحيح");
  const roster = await rosterFor(session);
  const student = roster.find((item) => String(item._id) === id);
  if (!student) throw new AppError("الطالب ليس ضمن هذه الحلقة", 400);
  return student;
}

// موعد الواجب الافتراضي: يوم الحلقة التالي، أو اليوم التالي لو أيام الحلقة غير محددة
function nextMeetingDay(halaqa, fromDay) {
  const days = effectiveDays(halaqa);
  if (!days.length) return addDays(fromDay, 1);
  for (let offset = 1; offset <= 7; offset += 1) {
    const candidate = addDays(fromDay, offset);
    if (days.includes(weekdayOf(candidate))) return candidate;
  }
  return addDays(fromDay, 1);
}

// المقطع التالي المقترح بعد آخر حفظ (داخل نفس السورة)
function continuationOf(portion) {
  if (!portion?.surah || !portion.toAyah) return null;
  const max = ayahCount(portion.surah);
  if (portion.toAyah >= max) return null;
  const length = portion.toAyah - portion.fromAyah + 1;
  return { surah: portion.surah, fromAyah: portion.toAyah + 1, toAyah: Math.min(max, portion.toAyah + length) };
}

async function sessionCounts(sessionIds) {
  const rows = await FollowUp.aggregate([
    { $match: { report: { $in: sessionIds } } },
    { $group: { _id: { report: "$report", attendance: "$attendance" }, count: { $sum: 1 } } },
  ]);
  const map = new Map();
  rows.forEach(({ _id, count }) => {
    const key = String(_id.report);
    if (!map.has(key)) map.set(key, { present: 0, late: 0, absent: 0, excused: 0, recorded: 0 });
    map.get(key)[_id.attendance] += count;
    map.get(key).recorded += count;
  });
  return (id) => map.get(String(id)) || { present: 0, late: 0, absent: 0, excused: 0, recorded: 0 };
}

// مشاركات الفجر لليوم (مبادرات preset=fajr): أفضل مشاركة لكل طالب
async function fajrByStudent(studentIds, day) {
  if (!studentIds.length) return new Map();
  const initiatives = await Initiative.find({ preset: "fajr" }).select("_id").lean();
  if (!initiatives.length) return new Map();
  const entries = await InitiativeEntry.find({
    initiative: { $in: initiatives.map((item) => item._id) }, student: { $in: studentIds }, day,
  }).select("student status prayerPlace").lean();
  const map = new Map();
  for (const entry of entries) {
    const key = String(entry.student);
    const current = map.get(key);
    if (!current || (entry.status === "approved" && current.status !== "approved")) {
      map.set(key, { status: entry.status, place: entry.prayerPlace || null });
    }
  }
  return map;
}

// تقييم اليوم لكل سجل في الجلسة
async function dailyFor(session, halaqa, records) {
  const fajr = await fajrByStudent(records.map((item) => item.student), sessionDay(session));
  return new Map(records.map((record) => [
    String(record.student),
    daily.computeDaily(record, { startTime: halaqa.startTime, fajr: fajr.get(String(record.student)) }),
  ]));
}

// مسح/ضبط وقت الوصول تلقائيًا مع الحضور: الحاضر في جلسة اليوم المفتوحة يأخذ وقت الضغط، والغائب بلا وقت وصول
// مشاركة ملاحظة السلوك / التقييم الكامل مع ولي الأمر (خاصة) + إشعاره بما تغيّر
async function shareWithParents(session, halaqa, records) {
  const dailyBy = await dailyFor(session, halaqa, records);
  const changed = await sessionReport.syncParentShares(session, halaqa, dailyBy, records);
  if (!changed.length) return;
  const students = await Student.find({ _id: { $in: changed.map((item) => item.student) } }).select("fullName parent").lean();
  const day = sessionDay(session);
  await notify(students.filter((student) => student.parent).map((student) => {
    const snapshot = changed.find((item) => String(item.student) === String(student._id)).snapshot;
    const name = student.fullName.split(" ")[0];
    return {
      user: student.parent,
      type: "followup",
      key: `share:${session._id}:${student._id}:${snapshot.at.getTime()}`,
      title: snapshot.report ? `تقرير ${name} الكامل — ${day}` : `ملاحظة من المعلم عن ${name}`,
      body: snapshot.report ? `مجموع اليوم ${snapshot.report.total} من ${snapshot.report.max}` : snapshot.behavior.note,
      link: `/dashboard/children/${student._id}?tab=records`,
    };
  }));
}

// تقرير الجلسة لغرفة الحلقة (مرة واحدة لكل جلسة؛ إعادة الإنهاء تحدّث نفس البطاقة)
async function postSessionReport(session, halaqa, user, { onlyIfExists = false } = {}) {
  const report = await sessionReport.buildGroupReport(session, halaqa);
  if (!report.students.length) return;
  await postToHalaqaRoom({
    halaqaId: halaqa._id, sender: user, kind: "session_report",
    text: sessionReport.reportText(report), payload: report, key: `session-report-${session._id}`, onlyIfExists,
  });
  await postKnightCard(session, halaqa, user, { onlyIfExists });
}

// إشعار ولي أمر الفارس: بعد إنهاء الجلسة وتأكيد المعلم (المفتاح يمنع التكرار)
async function notifyKnights(session, halaqa) {
  if (session.status !== "completed" || session.knight?.status !== "confirmed" || !session.knight.students?.length) return;
  const students = await Student.find({ _id: { $in: session.knight.students }, active: true }).select("fullName gender parent").lean();
  const day = sessionDay(session);
  await notify(students.filter((student) => student.parent).map((student) => {
    const girl = student.gender === "female";
    const name = student.fullName.split(" ")[0];
    return {
      user: student.parent,
      type: "followup",
      key: `knight:${session._id}:${student._id}`,
      title: girl ? `🏆 بنتك ${name} نجمة الحلقة` : `🏆 ابنك ${name} فارس الحلقة`,
      body: `ما شاء الله، ${girl ? "اختارها" : "اختاره"} المعلم في حلقة ${halaqa.name} يوم ${day}. بارك الله ${girl ? "فيها" : "فيه"}.`,
      link: `/dashboard/children/${student._id}?tab=records`,
    };
  }));
}

// بطاقة «فارس/فرسان الحلقة» في الغرفة: بس لما المعلم يأكد الاختيار
async function postKnightCard(session, halaqa, user, { onlyIfExists = false } = {}) {
  if (session.knight?.status !== "confirmed" || !session.knight.students?.length) return;
  const students = await Student.find({ _id: { $in: session.knight.students } }).select("fullName gender photoVersion").lean();
  if (!students.length) return;
  const girls = students.filter((st) => st.gender === "female").length > students.length / 2;
  const plural = students.length > 1;
  const title = girls ? (plural ? "نجمات الحلقة" : "نجمة الحلقة") : (plural ? "فرسان الحلقة" : "فارس الحلقة");
  const day = sessionDay(session);
  await postToHalaqaRoom({
    halaqaId: halaqa._id, sender: user, kind: "halaqa_knights",
    text: `🏆 ${title} — حلقة ${halaqa.name} · ${day}`,
    payload: {
      session: String(session._id), halaqa: halaqa.name, day, girls, title,
      students: students.map((st) => ({ id: String(st._id), name: st.fullName, photoVersion: st.photoVersion || null })),
    },
    key: `halaqa-knights-${session._id}`, onlyIfExists,
  });
}

// اقتراح الفارس + اختيار المعلم، للعرض في صفحة الجلسة
function knightView(session, halaqa, students) {
  const rows = students.filter((row) => row.record).map((row) => ({
    student: String(row.student._id), attendance: row.record.attendance, total: knights.ratedTotal(row.daily),
  }));
  return {
    minScore: halaqa.knightMinScore ?? null,
    max: knights.MAX_TOTAL,
    limit: knights.MAX_KNIGHTS,
    suggested: knights.suggestKnights(rows, halaqa.knightMinScore),
    status: session.knight?.status || null,
    selected: (session.knight?.students || []).map(String),
  };
}

// بعد إنهاء الجلسة: النشر في الغرفة مباشرة لو المراجعة متوقفة أو المنهي مراجع، وإلا «في انتظار المراجعة» + إبلاغ المراجعين
async function publishOrQueue(session, halaqa, user) {
  const settings = await reportReview.loadSettings();
  if (session.roomReport?.status === "published" || !settings.enabled || reportReview.canPublish(user, halaqa)) {
    await postSessionReport(session, halaqa, user);
    await HalaqaReport.updateOne({ _id: session._id }, {
      "roomReport.status": "published", "roomReport.publishedAt": session.roomReport?.publishedAt || new Date(),
      "roomReport.publishedBy": session.roomReport?.publishedBy || user._id,
    });
    return "published";
  }
  await HalaqaReport.updateOne({ _id: session._id }, { "roomReport.status": "pending", "roomReport.requestedAt": new Date() });
  const reviewers = await reportReview.reviewersFor(halaqa);
  const day = sessionDay(session);
  await notify(reviewers.map((reviewer) => ({
    user: reviewer._id, type: "report_review", key: `room_report_review:${session._id}`,
    title: `تقرير حلقة ${halaqa.name} مستني مراجعتك`, body: `جلسة ${day}: راجع التقييم والمطلوب ثم انشره في غرفة الحلقة.`,
    link: `/dashboard/sessions/${session._id}`,
  })));
  return "pending";
}

// تعديل جلسة مكتملة (تقييم أو مطلوب): بطاقة الغرفة تتحدث (لا تُرسل بطاقة جديدة)
async function refreshSessionReport(session, halaqa, user) {
  if (session.status !== "completed") return;
  try {
    await postSessionReport(session, halaqa, user, { onlyIfExists: true });
  } catch (error) {
    console.error("[session] report refresh failed:", error.message);
  }
}

const isLiveToday = (session) => (session.status || "completed") === "open" && sessionDay(session) === today();

async function settleArrivals(session, halaqa, studentIds) {
  await arrivals.applyLateness(session, halaqa, studentIds);
  if (isLiveToday(session)) await arrivals.notifyArrivals(session, studentIds);
}

async function syncArrivals(session, items) {
  const ids = (list) => list.map((item) => new mongoose.Types.ObjectId(String(item.student)));
  const attended = items.filter((item) => ATTENDED.includes(item.attendance));
  const away = items.filter((item) => !ATTENDED.includes(item.attendance));
  const ops = [];
  if (attended.length && isLiveToday(session)) {
    ops.push(FollowUp.updateMany(
      { report: session._id, student: { $in: ids(attended) }, arrivedAt: { $exists: false } },
      { $set: { arrivedAt: new Date() } },
    ));
  }
  if (away.length) {
    ops.push(FollowUp.updateMany(
      { report: session._id, student: { $in: ids(away) }, arrivedAt: { $exists: true } },
      { $unset: { arrivedAt: 1, arrivalEdited: 1 } },
    ));
  }
  await Promise.all(ops);
}

const serializeSession = (session, halaqa, extra = {}) => ({
  _id: session._id,
  halaqa: { _id: halaqa._id, name: halaqa.name },
  teacher: session.teacher,
  day: sessionDay(session),
  status: session.status || "completed",
  generalTopic: session.generalTopic || null,
  generalNotes: session.generalNotes || null,
  completedAt: session.completedAt || null,
  // مجموعات البرامج الأونلاين: رابط الجلسة أو رابط المجموعة (للمعلم/المشرف/الإدارة ضمن النطاق فقط)
  deliveryMode: halaqa.deliveryMode || "in_person",
  attendanceMethod: session.attendanceMethod || "bulk",
  correctionStatus: session.correctionStatus || "none",
  reviewCount: (session.reviewNotes || []).length,
  roomReport: session.roomReport?.status || null,
  meetingLink: session.meetingLink || halaqa.meetingLink || null,
  ...extra,
});

// يجد جلسة اليوم للحلقة (بما فيها الجلسات القديمة قبل حقل day)
async function findSessionForDay(halaqaId, day) {
  const current = await HalaqaReport.findOne({ halaqa: halaqaId, day });
  if (current) return current;
  const legacy = await HalaqaReport.find({
    halaqa: halaqaId,
    day: { $exists: false },
    date: { $gte: dateFromDay(addDays(day, -1)), $lte: dateFromDay(addDays(day, 1)) },
  });
  return legacy.find((item) => dayOf(item.date) === day) || null;
}

// POST /api/sessions { halaqa, date? } — يفتح جلسة اليوم أو يرجع الموجودة (بدون تكرار)
exports.openSession = catchAsync(async (req, res) => {
  const halaqaId = assertObjectId(req.body.halaqa, "اختر الحلقة");
  const halaqa = await canAccessHalaqa(req.user, halaqaId);
  if (!halaqa) throw new AppError("الحلقة غير موجودة أو ليست ضمن صلاحياتك", 404);
  if (!halaqa.active) throw new AppError("الحلقة متوقفة، لا يمكن تسجيل جلسات لها", 400);

  const todayDay = today();
  const day = req.body.date === undefined || req.body.date === "" ? todayDay : assertDay(req.body.date);
  if (day > todayDay) throw new AppError("لا يمكن تسجيل جلسة بتاريخ لم يأتِ بعد", 400);
  if (req.user.role === "teacher" && daysBetween(day, todayDay) > editWindowDays()) {
    throw new AppError(`لا يمكن تسجيل جلسة أقدم من ${editWindowDays()} أيام. تواصل مع الإدارة`, 400);
  }

  const existing = await findSessionForDay(halaqa._id, day);
  if (existing) return res.status(200).json({ success: true, created: false, data: serializeSession(existing, halaqa) });

  try {
    const session = await HalaqaReport.create({
      halaqa: halaqa._id,
      teacher: req.user.role === "teacher" ? req.user._id : halaqa.teacher,
      createdBy: req.user._id,
      date: dateFromDay(day),
      day,
      status: "open",
    });
    return res.status(201).json({ success: true, created: true, data: serializeSession(session, halaqa) });
  } catch (error) {
    // طلبان في نفس اللحظة: الـunique index يمنع التكرار ونرجع الجلسة الموجودة
    if (error.code === 11000) {
      const session = await HalaqaReport.findOne({ halaqa: halaqa._id, day });
      return res.status(200).json({ success: true, created: false, data: serializeSession(session, halaqa) });
    }
    throw error;
  }
});

// GET /api/sessions?halaqa=&from=&to=&status=&page=&limit=
exports.listSessions = catchAsync(async (req, res) => {
  const filter = await halaqaFieldScope(req.user);
  if (typeof req.query.halaqa === "string" && req.query.halaqa) {
    const halaqaId = assertObjectId(req.query.halaqa, "الحلقة غير صحيحة");
    if (filter.halaqa && !filter.halaqa.$in.some((id) => String(id) === halaqaId)) {
      return res.json({ success: true, results: 0, total: 0, data: [] });
    }
    filter.halaqa = halaqaId;
  }
  if (req.query.status === "open" || req.query.status === "completed") filter.status = req.query.status;
  // قائمة المراجعة: طلبات التصحيح المفتوحة أو المحلولة (Phase 07)
  if (["requested", "resolved"].includes(req.query.correction)) filter.correctionStatus = req.query.correction;
  if (req.query.reviewed === "false") filter["reviewNotes.0"] = { $exists: false };
  if (req.query.from) filter.day = { ...(filter.day || {}), $gte: assertDay(req.query.from) };
  if (req.query.to) filter.day = { ...(filter.day || {}), $lte: assertDay(req.query.to) };

  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 20, 1), 100);
  const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
  const [total, sessions] = await Promise.all([
    HalaqaReport.countDocuments(filter),
    HalaqaReport.find(filter).sort({ date: -1 }).skip((page - 1) * limit).limit(limit)
      .populate("halaqa", "name").populate("teacher", "name").lean(),
  ]);
  const countsFor = await sessionCounts(sessions.map((item) => item._id));
  const data = sessions.map((session) => ({
    _id: session._id,
    day: sessionDay(session),
    status: session.status || "completed",
    halaqa: session.halaqa ? { _id: session.halaqa._id, name: session.halaqa.name } : null,
    teacher: session.teacher ? { _id: session.teacher._id, name: session.teacher.name } : null,
    generalTopic: session.generalTopic || null,
    counts: countsFor(session._id),
    correctionStatus: session.correctionStatus || "none",
    reviewCount: (session.reviewNotes || []).length,
    roomReport: session.roomReport?.status || null,
    lastReview: session.reviewNotes?.length ? { kind: session.reviewNotes.at(-1).kind, byName: session.reviewNotes.at(-1).byName, at: session.reviewNotes.at(-1).at } : null,
  }));
  res.json({ success: true, results: data.length, total, page, pages: Math.ceil(total / limit), data });
});

// GET /api/sessions/:id — الجلسة كاملة للمعلم/الإدارة/المشرف: الطلاب وسجلاتهم وواجباتهم والاقتراحات
exports.getSession = catchAsync(async (req, res) => {
  const { session, halaqa } = await loadSession(req.user, req.params.id);
  const roster = await rosterFor(session);
  const studentIds = roster.map((item) => item._id);

  const [records, homework, lastMemorization, lastFarReview] = await Promise.all([
    FollowUp.find({ report: session._id }).lean(),
    Homework.find({
      student: { $in: studentIds },
      $or: [{ session: session._id }, { status: "pending" }, { checkedSession: session._id }],
    }).sort({ dueDay: 1 }).lean(),
    FollowUp.aggregate([
      { $match: { student: { $in: studentIds }, "memorization.surah": { $exists: true }, report: { $ne: session._id } } },
      { $sort: { createdAt: -1 } },
      { $group: { _id: "$student", memorization: { $first: "$memorization" } } },
    ]),
    FollowUp.aggregate([
      { $match: { student: { $in: studentIds }, "farReview.surah": { $exists: true }, report: { $ne: session._id } } },
      { $sort: { createdAt: -1 } },
      { $group: { _id: "$student", farReview: { $first: "$farReview" } } },
    ]),
  ]);

  const recordBy = new Map(records.map((item) => [String(item.student), item]));
  const lastBy = new Map(lastMemorization.map((item) => [String(item._id), item.memorization]));
  const lastFarBy = new Map(lastFarReview.map((item) => [String(item._id), item.farReview]));
  const day = sessionDay(session);
  const students = roster.map((student) => {
    const key = String(student._id);
    const mine = homework.filter((item) => String(item.student) === key);
    // واجبات سابقة تنتظر المتابعة (أُسندت في جلسة أخرى) أو تمت متابعتها في هذه الجلسة
    const toCheck = mine.filter((item) => String(item.session) !== String(session._id)
      && (item.status === "pending" || String(item.checkedSession) === String(session._id)));
    const assigned = mine.filter((item) => String(item.session) === String(session._id));
    const newestFirst = [...toCheck].reverse();
    const pendingMemorization = newestFirst.find((item) => item.type === "memorization" && item.portion?.surah);
    const pendingReview = newestFirst.find((item) => item.type === "review" && item.portion?.surah);
    const pendingFar = newestFirst.find((item) => item.type === "far_review" && item.portion?.surah);
    const last = lastBy.get(key);
    const todayMem = recordBy.get(key)?.memorization;
    return {
      student,
      record: recordBy.get(key) || null,
      homeworkToCheck: toCheck,
      assignedHomework: assigned,
      suggestions: {
        memorization: pendingMemorization?.portion || continuationOf(last) || null,
        review: pendingReview?.portion || null,
        farReview: pendingFar?.portion || null,
        // اقتراح «المطلوب الجديد» للحلقة القادمة: يكمل من حيث وقف النهارده بنفس المقدار
        nextMemorization: continuationOf(todayMem?.surah ? todayMem : (pendingMemorization?.portion || last)) || null,
      },
      lastMemorization: last || null,
      lastFarReview: lastFarBy.get(key) || null,
    };
  });

  const notified = await arrivals.notifiedStudents(session._id, studentIds);
  students.forEach((row) => { row.parentNotified = notified.has(String(row.student._id)); });

  const access = editAccess(req.user, session, halaqa);
  const counts = (await sessionCounts([session._id]))(session._id);
  // الدرجة التعليمية حسب الإصدار الساري وقت الجلسة (تُحسب على الخادم فقط)
  const scoringSettings = await scoring.loadScoring();
  const config = scoring.versionAt(scoringSettings, session.completedAt || session.date);
  const dailyBy = await dailyFor(session, halaqa, records);
  for (const row of students) {
    const checked = homework.filter((h) => String(h.student) === String(row.student._id) && String(h.checkedSession) === String(session._id)).map((h) => h.status);
    row.score = row.record ? scoring.scoreRecord(row.record, checked, config) : null;
    row.daily = dailyBy.get(String(row.student._id)) || null;
  }
  res.json({
    success: true,
    data: {
      session: serializeSession(session, halaqa, { counts, canPublishReport: reportReview.canPublish(req.user, halaqa), rosterSize: roster.filter((item) => item.inHalaqa).length, startTime: halaqa.startTime || null }),
      review: { correctionStatus: session.correctionStatus || "none", notes: session.reviewNotes || [] },
      scoring: { version: config.version ?? 0, provisional: Boolean(config.provisional) },
      students,
      canEdit: access.canEdit,
      readOnlyReason: access.canEdit ? null : access.reason,
      defaultDueDay: nextMeetingDay(halaqa, day),
      knight: { ...knightView(session, halaqa, students), canDecide: access.canEdit || reportReview.canPublish(req.user, halaqa), canSetMin: canSetKnightMin(req.user, halaqa) },
    },
  });
});

// PUT /api/sessions/:id/attendance { records: [{ student, attendance }] } — حفظ جماعي للحضور
exports.saveAttendance = catchAsync(async (req, res) => {
  const { session, halaqa } = await loadSession(req.user, req.params.id);
  assertCanEdit(req.user, session, halaqa);

  const { records } = req.body;
  if (!Array.isArray(records) || !records.length || records.length > MAX_ROSTER) {
    throw new AppError("أرسل حالة الحضور للطلاب", 400);
  }
  const roster = await rosterFor(session);
  const allowed = new Set(roster.map((item) => String(item._id)));
  const seen = new Set();
  const operations = records.map((item) => {
    const student = assertObjectId(item?.student, "الطالب غير صحيح");
    if (!allowed.has(student)) throw new AppError("أحد الطلاب ليس ضمن هذه الحلقة", 400);
    if (seen.has(student)) throw new AppError("الطالب مكرر في القائمة", 400);
    seen.add(student);
    const attendance = assertAttendance(item.attendance);
    const attendanceSource = item.source === "live_review" ? "live_review" : "manual";
    return {
      updateOne: {
        filter: { report: session._id, student: new mongoose.Types.ObjectId(student) },
        update: { $set: { attendance, attendanceSource, recordedBy: req.user._id } },
        upsert: true,
      },
    };
  });
  await FollowUp.bulkWrite(operations, { ordered: false });
  await syncArrivals(session, records.map((item) => ({ student: item.student, attendance: item.attendance })));
  await settleArrivals(session, halaqa, records.map((item) => item.student));
  automation.emit("attendance.recorded", { session: session._id, halaqa: halaqa._id, day: sessionDay(session) });

  const counts = (await sessionCounts([session._id]))(session._id);
  res.json({ success: true, message: "تم حفظ الحضور", data: { counts } });
});

// POST /api/sessions/:id/arrivals { student, attendance?: present|late }
// تسجيل وصول فردي: جلسة اليوم المفتوحة فقط، ووقت الوصول من ساعة الخادم (يعدّله المعلم بعدها من متابعة الطالب).
exports.recordArrival = catchAsync(async (req, res) => {
  const { session, halaqa } = await loadSession(req.user, req.params.id);
  assertCanEdit(req.user, session, halaqa);
  if ((session.status || "completed") !== "open") throw new AppError("تسجيل الوصول متاح أثناء الجلسة المفتوحة فقط", 400);
  if (sessionDay(session) !== today()) throw new AppError("تسجيل الوصول متاح لجلسة اليوم فقط", 400);
  const student = assertObjectId(req.body?.student, "الطالب غير صحيح");
  const attendance = req.body?.attendance === undefined ? "present" : req.body.attendance;
  if (!["present", "late"].includes(attendance)) throw new AppError("حالة الوصول حضور أو تأخر فقط", 400);
  const roster = await rosterFor(session);
  if (!roster.some((item) => String(item._id) === student)) throw new AppError("الطالب ليس ضمن هذه الحلقة", 400);
  const existing = await FollowUp.findOne({ report: session._id, student }).select("arrivedAt").lean();
  if (existing?.arrivedAt) throw new AppError("سُجّل وصول هذا الطالب مسبقًا", 409);
  const now = new Date();
  const saved = await FollowUp.findOneAndUpdate(
    { report: session._id, student, arrivedAt: { $exists: false } },
    { $set: { attendance, arrivedAt: now, recordedBy: req.user._id } },
    { upsert: true, returnDocument: "after", runValidators: true },
  ).catch((error) => { if (error.code === 11000) throw new AppError("سُجّل وصول هذا الطالب مسبقًا", 409); throw error; });
  await settleArrivals(session, halaqa, [saved.student]);
  const record = await FollowUp.findById(saved._id);
  if (session.attendanceMethod !== "individual_arrival") await HalaqaReport.updateOne({ _id: session._id }, { $set: { attendanceMethod: "individual_arrival" } });
  const counts = (await sessionCounts([session._id]))(session._id);
  res.status(201).json({ success: true, message: "تم تسجيل الوصول", data: { record, counts } });
});

function parseHomeworkItem(item, { session, halaqa }) {
  if (!item || typeof item !== "object") throw new AppError("بيانات الواجب غير صحيحة", 400);
  const type = item.type || "memorization";
  if (!HOMEWORK_TYPES.includes(type)) throw new AppError("نوع الواجب غير صحيح", 400);
  const portion = parsePortion(item.portion, { label: "مقطع الواجب", span: type === "far_review", multi: type === "far_review" || type === "review" });
  const description = parseNote(item.description, 300, "وصف الواجب");
  if (!portion && !description) throw new AppError("حدد مقطع الواجب أو اكتب وصفه", 400);
  const day = sessionDay(session);
  const dueDay = item.dueDay ? assertDay(item.dueDay, "موعد الواجب غير صحيح") : nextMeetingDay(halaqa, day);
  if (dueDay < day || daysBetween(day, dueDay) > 60) throw new AppError("موعد الواجب يجب أن يكون خلال 60 يومًا من الجلسة", 400);
  return { type, portion: portion || undefined, description: description || undefined, dueDay };
}

// تحديث صريح: الحقل غير المحدد يُمسح (لو تغير الواجب من مقطع إلى وصف مثلًا)
function homeworkUpdate({ halaqa, user, item }) {
  const set = { halaqa: halaqa._id, assignedBy: user._id, dueDay: item.dueDay };
  const unset = {};
  if (item.portion) set.portion = item.portion; else unset.portion = 1;
  if (item.description) set.description = item.description; else unset.description = 1;
  return { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}), $setOnInsert: { status: "pending" } };
}

async function upsertHomework({ session, halaqa, studentId, user, item }) {
  return Homework.findOneAndUpdate(
    { session: session._id, student: studentId, type: item.type },
    homeworkUpdate({ halaqa, user, item }),
    { upsert: true, returnDocument: "after", runValidators: true },
  );
}

// PUT /api/sessions/:id/students/:studentId — متابعة طالب واحد
// { attendance?, memorization?, review?, overallGrade?, parentNote?, teacherNotes?, homework?: [...], homeworkChecks?: [...] }
// أي حقل null = مسح، وأي حقل غير مرسل = يبقى كما هو
exports.saveStudentRecord = catchAsync(async (req, res) => {
  const { session, halaqa } = await loadSession(req.user, req.params.id);
  assertCanEdit(req.user, session, halaqa);
  const student = await assertRosterStudent(session, req.params.studentId);
  const body = req.body || {};

  const existing = await FollowUp.findOne({ report: session._id, student: student._id });
  const attendance = body.attendance === undefined ? existing?.attendance : assertAttendance(body.attendance);
  if (!attendance) throw new AppError("سجّل حضور الطالب أولًا", 400);

  const set = { attendance, recordedBy: req.user._id };
  const unset = {};
  const assign = (field, value) => {
    if (value === undefined) return;
    if (value === null) unset[field] = 1;
    else set[field] = value;
  };
  assign("memorization", parsePortion(body.memorization, { graded: true, label: "الحفظ الجديد" }));
  assign("review", parsePortion(body.review, { graded: true, label: "المراجعة", multi: true }));
  assign("farReview", parsePortion(body.farReview, { graded: true, label: "المراجعة البعيدة", span: true, multi: true }));
  assign("mistakeLog", parseMistakeLog(body.mistakeLog));
  if (body.overallGrade !== undefined) assign("overallGrade", parseGrade(body.overallGrade, "التقييم العام"));
  for (const key of ["shareBehavior", "shareReport"]) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== "boolean") throw new AppError("بيانات الإرسال لولي الأمر غير صحيحة", 400);
    if (body[key]) set[key] = true; else unset[key] = 1;
  }
  assign("parentNote", parseNote(body.parentNote, 500, "ملاحظة ولي الأمر"));
  assign("teacherNotes", parseNote(body.teacherNotes, 1000, "الملاحظة الداخلية"));

  // تقييم اليوم: البنود المرسلة تُدمج مع المحفوظ (null لبند = مسحه)
  if (body.evaluation !== undefined) {
    if (body.evaluation === null) unset.evaluation = 1;
    else {
      const parsed = daily.parseEvaluation(body.evaluation) || {};
      const merged = { ...(existing?.evaluation?.toObject?.() || existing?.evaluation || {}), ...parsed };
      for (const [key, value] of Object.entries(body.evaluation)) {
        if (value === null || value === "") delete merged[key];
      }
      if (Object.keys(merged).length) set.evaluation = merged; else unset.evaluation = 1;
    }
  }

  // وقت الوصول: يُضبط تلقائيًا في جلسة اليوم، ويعدّله المعلم بـ arrivalTime "HH:MM" بتوقيت المركز
  let arrivalChange = null;
  if (ATTENDED.includes(attendance)) {
    if (body.arrivalTime !== undefined && body.arrivalTime !== null && body.arrivalTime !== "") {
      const at = daily.dateAtLocalTime(sessionDay(session), body.arrivalTime);
      if (!existing?.arrivedAt || existing.arrivedAt.getTime() !== at.getTime()) {
        set.arrivedAt = at;
        set.arrivalEdited = { at: new Date(), by: req.user._id, from: existing?.arrivedAt || undefined };
        arrivalChange = { from: daily.localTimeOf(existing?.arrivedAt), to: body.arrivalTime };
      }
    } else if (!existing?.arrivedAt && isLiveToday(session)) {
      set.arrivedAt = new Date();
    }
  } else if (existing?.arrivedAt) {
    unset.arrivedAt = 1;
    unset.arrivalEdited = 1;
  }
  if (!ATTENDED.includes(attendance) && (set.evaluation || (existing?.evaluation && !unset.evaluation))) {
    unset.evaluation = 1;
    delete set.evaluation;
  }

  // لا تسميع لطالب غائب
  if (!ATTENDED.includes(attendance)) {
    const hasRecitation = (set.memorization || (existing?.memorization?.surah && !unset.memorization))
      || (set.review || (existing?.review?.surah && !unset.review))
      || (set.farReview || (existing?.farReview?.surah && !unset.farReview));
    if (hasRecitation) throw new AppError("لا يمكن تسجيل حفظ أو مراجعة لطالب غائب", 400);
  }

  // الواجبات الجديدة لهذه الجلسة: المرسَل هو القائمة الكاملة (الأنواع غير المرسلة تُحذف لو لم تُتابع بعد)
  let homeworkItems;
  if (body.homework !== undefined) {
    if (body.homework !== null && !Array.isArray(body.homework)) throw new AppError("بيانات الواجب غير صحيحة", 400);
    homeworkItems = (body.homework || []).map((item) => parseHomeworkItem(item, { session, halaqa }));
    if (new Set(homeworkItems.map((item) => item.type)).size !== homeworkItems.length) {
      throw new AppError("لكل نوع واجب واحد فقط في الجلسة", 400);
    }
  }

  // متابعة واجبات سابقة
  let checks = [];
  if (body.homeworkChecks !== undefined) {
    if (!Array.isArray(body.homeworkChecks)) throw new AppError("بيانات متابعة الواجب غير صحيحة", 400);
    checks = body.homeworkChecks.map((item) => ({
      id: assertObjectId(item?.id, "الواجب غير صحيح"),
      status: HOMEWORK_STATUSES.includes(item?.status) ? item.status : (() => { throw new AppError("حالة الواجب غير صحيحة", 400); })(),
      teacherNote: parseNote(item?.teacherNote, 500, "ملاحظة الواجب"),
    }));
    const owned = await Homework.countDocuments({ _id: { $in: checks.map((item) => item.id) }, student: student._id });
    if (owned !== checks.length) throw new AppError("أحد الواجبات لا يخص هذا الطالب", 400);
  }

  const update = { $set: set };
  if (Object.keys(unset).length) update.$unset = unset;
  // تعديل بعد إنهاء الجلسة: حفظ لقطة ما قبل التعديل (آخر 20) — لا تُرسل لولي الأمر
  if (existing && session.status === "completed") {
    const pick = (({ attendance, memorization, review, farReview, overallGrade, parentNote, mistakeLog, evaluation, arrivedAt }) => ({ attendance, memorization, review, farReview, overallGrade, parentNote, mistakeLog, evaluation, arrivedAt }))(existing.toObject());
    update.$push = { revisions: { $each: [{ at: new Date(), by: req.user._id, byName: req.user.name, before: pick }], $slice: -20 } };
  }
  let record = await FollowUp.findOneAndUpdate(
    { report: session._id, student: student._id },
    update,
    { upsert: true, returnDocument: "after", runValidators: true },
  );
  await settleArrivals(session, halaqa, [student._id]);
  record = await FollowUp.findById(record._id);

  if (homeworkItems) {
    await Promise.all(homeworkItems.map((item) => upsertHomework({ session, halaqa, studentId: student._id, user: req.user, item })));
    await Homework.deleteMany({
      session: session._id,
      student: student._id,
      status: "pending",
      type: { $nin: homeworkItems.map((item) => item.type) },
    });
  }
  if (checks.length) {
    await Homework.bulkWrite(checks.map((item) => ({
      updateOne: {
        filter: { _id: item.id, student: student._id },
        update: item.status === "pending"
          ? { $set: { status: "pending" }, $unset: { checkedAt: 1, checkedBy: 1, checkedSession: 1 } }
          : {
            $set: {
              status: item.status, checkedAt: new Date(), checkedBy: req.user._id, checkedSession: session._id,
              ...(item.teacherNote !== undefined && item.teacherNote !== null ? { teacherNote: item.teacherNote } : {}),
            },
          },
      },
    })));
  }

  if (arrivalChange) {
    await audit.record(req.user, {
      action: "session.arrival_edit",
      entity: { type: "student", id: student._id, label: student.fullName },
      summary: `تعديل وقت وصول ${student.fullName} في جلسة ${sessionDay(session)}`,
      changes: [{ field: "arrivalTime", from: arrivalChange.from, to: arrivalChange.to }],
      meta: { session: session._id, halaqa: halaqa._id },
    });
  }

  // ملاحظة السلوك تُسجَّل في كارت الطالب تلقائيًا (للطاقم فقط)
  await incidents.syncFromEvaluation({ record, session, halaqa, user: req.user });
  // جلسة مكتملة: ما يُشارك مع ولي الأمر يتحدث فورًا
  if (session.status === "completed") {
    try {
      await shareWithParents(session, halaqa, [record.toObject()]);
    } catch (error) {
      console.error("[session] parent share failed:", error.message);
    }
    await refreshSessionReport(session, halaqa, req.user);
  }

  const homework = await Homework.find({ student: student._id, $or: [{ session: session._id }, { checkedSession: session._id }] }).lean();
  const recordDaily = (await dailyFor(session, halaqa, [record.toObject()])).get(String(student._id)) || null;
  res.json({ success: true, message: "تم حفظ متابعة الطالب", data: { record, homework, daily: recordDaily } });
});

// POST /api/sessions/:id/homework { homework: {...}, students?: [ids] } — واجب موحد لعدة طلاب
// الافتراضي: كل الطلاب الحاضرين والمتأخرين في الجلسة
exports.assignBulkHomework = catchAsync(async (req, res) => {
  const { session, halaqa } = await loadSession(req.user, req.params.id);
  assertCanEdit(req.user, session, halaqa);
  const item = parseHomeworkItem(req.body.homework, { session, halaqa });

  let studentIds;
  if (req.body.students !== undefined) {
    if (!Array.isArray(req.body.students) || !req.body.students.length || req.body.students.length > MAX_ROSTER) {
      throw new AppError("اختر الطلاب", 400);
    }
    const roster = new Set((await rosterFor(session)).map((s) => String(s._id)));
    studentIds = [...new Set(req.body.students.map((id) => assertObjectId(id, "الطالب غير صحيح")))];
    if (studentIds.some((id) => !roster.has(id))) throw new AppError("أحد الطلاب ليس ضمن هذه الحلقة", 400);
  } else {
    studentIds = (await FollowUp.find({ report: session._id, attendance: { $in: ATTENDED } }).select("student").lean())
      .map((r) => String(r.student));
  }
  if (!studentIds.length) throw new AppError("سجّل الحضور أولًا، ثم أسند الواجب للحاضرين", 400);

  await Homework.bulkWrite(studentIds.map((studentId) => ({
    updateOne: {
      filter: { session: session._id, student: new mongoose.Types.ObjectId(studentId), type: item.type },
      update: homeworkUpdate({ halaqa, user: req.user, item }),
      upsert: true,
    },
  })));
  await refreshSessionReport(session, halaqa, req.user);
  res.json({ success: true, message: `تم إسناد الواجب لـ ${studentIds.length} طالب`, data: { count: studentIds.length } });
});

// إنهاء الجلسة يتطلب تقييم اليوم كاملًا لكل طالب حاضر (الفجر يأتي من المبادرة ولا يمنع الإنهاء)
async function assertEvaluationsComplete(session, halaqa, requestedByClient) {
  if (!daily.completionRequired(requestedByClient)) return;
  const records = await FollowUp.find({ report: session._id, attendance: { $in: ATTENDED } }).lean();
  if (!records.length) return;
  const dailyBy = await dailyFor(session, halaqa, records);
  const incomplete = records
    .map((record) => ({ student: String(record.student), missing: daily.missingForCompletion(dailyBy.get(String(record.student))) }))
    .filter((item) => item.missing.length);
  if (!incomplete.length) return;
  const labels = new Map(daily.ITEMS.map((item) => [item.key, item.label]));
  labels.set("punctuality", "وقت الوصول");
  const fields = [...new Set(incomplete.flatMap((item) => item.missing))].map((key) => labels.get(key));
  throw new AppError(`أكمل تقييم ${incomplete.length} طالب قبل إنهاء الجلسة: ${fields.join("، ")}`, 400, "EVALUATION_INCOMPLETE");
}

// PATCH /api/sessions/:id { generalTopic?, generalNotes?, status? } — بيانات الجلسة وإنهاؤها
exports.updateSession = catchAsync(async (req, res) => {
  const { session, halaqa } = await loadSession(req.user, req.params.id);
  assertCanEdit(req.user, session, halaqa);

  const topic = parseNote(req.body.generalTopic, 200, "موضوع الجلسة");
  const notes = parseNote(req.body.generalNotes, 1000, "ملاحظة الجلسة");
  if (topic !== undefined) session.generalTopic = topic || undefined;
  if (notes !== undefined) session.generalNotes = notes || undefined;
  const link = parseMeetingLink(req.body.meetingLink);
  if (link !== undefined) session.meetingLink = link || undefined;
  let justCompleted = false;
  if (req.body.status !== undefined) {
    if (!["open", "completed"].includes(req.body.status)) throw new AppError("حالة الجلسة غير صحيحة", 400);
    if (req.body.status === "completed" && session.status !== "completed") {
      await assertEvaluationsComplete(session, halaqa, req.body.dailyEvaluation);
      justCompleted = true;
      session.status = "completed";
      session.completedAt = new Date();
      session.completedBy = req.user._id;
    } else if (req.body.status === "open") {
      session.status = "open";
      session.completedAt = undefined;
      session.completedBy = undefined;
    }
  }
  if (!session.day) session.day = sessionDay(session);
  await session.save();
  // الإشعارات بعد نجاح الإنهاء فقط (مفاتيح ثابتة تمنع التكرار لو أُعيد فتح الجلسة وإنهاؤها)
  if (justCompleted) {
    await notifySessionCompleted(session);
    try { await notifyKnights(session, halaqa); } catch (error) { console.error("[knight] parent notify failed:", error.message); }
    try {
      const records = await FollowUp.find({ report: session._id }).lean();
      await shareWithParents(session, halaqa, records);
      await publishOrQueue(session, halaqa, req.user);
    } catch (error) {
      console.error("[session] report/share after completion failed:", error.message);
    }
    automation.emit("session.completed", { session: session._id, halaqa: halaqa._id, day: sessionDay(session) });
  }
  const counts = (await sessionCounts([session._id]))(session._id);
  res.json({ success: true, message: session.status === "completed" ? "تم إنهاء الجلسة" : "تم الحفظ", data: serializeSession(session, halaqa, { counts }) });
});

// PATCH /api/homework/:id { status, teacherNote? } — متابعة واجب من ملف الطالب
exports.checkHomework = catchAsync(async (req, res) => {
  const homework = await Homework.findById(assertObjectId(req.params.id));
  if (!homework) throw new AppError("الواجب غير موجود", 404);
  // التعديل للإدارة، أو لمعلم حلقة الطالب الحالية فقط (المشرف للقراءة)
  if (req.user.role !== "admin") {
    const student = await Student.findById(homework.student).select("halaqa");
    const halaqa = student?.halaqa ? await canAccessHalaqa(req.user, student.halaqa) : null;
    if (!halaqa || req.user.role !== "teacher") throw new AppError("الواجب غير موجود أو ليس ضمن صلاحياتك", 404);
  }

  if (!HOMEWORK_STATUSES.includes(req.body.status)) throw new AppError("حالة الواجب غير صحيحة", 400);
  const note = parseNote(req.body.teacherNote, 500, "ملاحظة الواجب");
  homework.status = req.body.status;
  if (req.body.status === "pending") {
    homework.checkedAt = undefined;
    homework.checkedBy = undefined;
    homework.checkedSession = undefined;
  } else {
    homework.checkedAt = new Date();
    homework.checkedBy = req.user._id;
  }
  if (note !== undefined) homework.teacherNote = note || undefined;
  await homework.save();
  res.json({ success: true, data: homework });
});

module.exports.helpers = { editAccess, rosterFor, nextMeetingDay, continuationOf, sessionCounts, findSessionForDay };


// ===== مراجعة تقارير الغرف قبل النشر =====
// GET /api/sessions/report-review — التقارير المنتظرة ضمن نطاق المراجع + الإعداد
exports.reportReviewQueue = catchAsync(async (req, res) => {
  const settings = await reportReview.loadSettings();
  const pending = await HalaqaReport.find({ "roomReport.status": "pending", status: "completed" })
    .sort({ "roomReport.requestedAt": 1 }).limit(200).lean();
  const items = [];
  for (const session of pending) {
    const halaqa = await canAccessHalaqa(req.user, session.halaqa);
    if (!halaqa || !reportReview.canPublish(req.user, halaqa)) continue;
    const counts = (await sessionCounts([session._id]))(session._id);
    items.push({
      _id: session._id, day: sessionDay(session), halaqa: { _id: halaqa._id, name: halaqa.name },
      requestedAt: session.roomReport?.requestedAt || session.completedAt || null, counts,
    });
  }
  res.json({ success: true, data: { items, settings, canManageSettings: req.user.role === "admin" } });
});

// PUT /api/sessions/report-review/settings { enabled } — الإدارة فقط
exports.updateReportReviewSettings = catchAsync(async (req, res) => {
  if (req.user.role !== "admin") throw new AppError("الإعداد للإدارة فقط", 403);
  const before = await reportReview.loadSettings();
  let next;
  try { next = await reportReview.saveSettings(req.body, req.user); } catch (error) { throw new AppError(error.message, 400); }
  await audit.record(req.user, {
    action: "settings.report_review", entity: { type: "setting", label: "مراجعة تقارير الحلقات" },
    summary: next.enabled ? "تفعيل مراجعة التقرير قبل النشر" : "إيقاف مراجعة التقرير قبل النشر",
    changes: [{ field: "enabled", from: before.enabled, to: next.enabled }],
  });
  res.json({ success: true, data: next });
});

// POST /api/sessions/:id/publish-report — المراجع ينشر تقرير الجلسة في غرفة الحلقة
exports.publishRoomReport = catchAsync(async (req, res) => {
  const { session, halaqa } = await loadSession(req.user, req.params.id);
  if (!reportReview.canPublish(req.user, halaqa)) throw new AppError("النشر للمشرف أو شؤون الطلاب أو الإدارة", 403);
  if ((session.status || "completed") !== "completed") throw new AppError("الجلسة لسه مفتوحة. المعلم ينهيها الأول", 400);
  await postSessionReport(session, halaqa, req.user);
  await HalaqaReport.updateOne({ _id: session._id }, {
    "roomReport.status": "published", "roomReport.publishedAt": new Date(), "roomReport.publishedBy": req.user._id,
  });
  await audit.record(req.user, {
    action: "session.report_publish", entity: { type: "session", id: session._id, label: `${halaqa.name} — ${sessionDay(session)}` },
    summary: `نشر تقرير حلقة ${halaqa.name} في غرفة الحلقة بعد المراجعة`,
  });
  res.json({ success: true, message: "تم نشر التقرير في غرفة الحلقة", data: { roomReport: "published" } });
});


// ===== فارس الحلقة =====
const canSetKnightMin = (user, halaqa) => user.role === "admin" || (user.role === "teacher" && String(halaqa.teacher) === String(user._id));

// PUT /api/sessions/:id/knight { students: [id] } | { skip: true } | { minScore }
// المعلم (أو المراجع) يأكد الفارس أو يغيّره أو يقول «مفيش النهارده». minScore بيتحفظ إعداد للحلقة كلها.
// POST /api/sessions/:id/first-attendees { students: [id], design, photos }
// المعلم يعاين الكارت ويختار الطلاب والتصميم ويبعته فورًا لغرفة الحلقة (بيحل محل البطاقة التلقائية)
const MAX_FIRST = 6;
exports.sendFirstAttendees = catchAsync(async (req, res) => {
  const { session, halaqa } = await loadSession(req.user, req.params.id);
  if (!editAccess(req.user, session, halaqa).canEdit && !reportReview.canPublish(req.user, halaqa)) {
    throw new AppError("إرسال الكارت لمعلم الجلسة أو المشرف", 403);
  }
  const day = sessionDay(session);
  if (day !== today()) throw new AppError("كارت أول الحاضرين بيتبعت يوم الحلقة بس", 400);
  if (!Array.isArray(req.body.students) || !req.body.students.length) throw new AppError("اختار طالب واحد على الأقل", 400);
  const ids = [...new Set(req.body.students.map((id) => assertObjectId(id, "الطالب غير صحيح")))];
  if (ids.length > MAX_FIRST) throw new AppError(`أقصى عدد ${MAX_FIRST} طلاب`, 400);
  const design = String(req.body.design || "");
  if (!/^[a-z-]{0,40}$/.test(design)) throw new AppError("التصميم غير صحيح", 400);
  const records = await FollowUp.find({ report: session._id, student: { $in: ids }, attendance: { $in: ATTENDED } }).select("student arrivedAt").lean();
  if (records.length !== ids.length) throw new AppError("الطلاب لازم يكونوا من الحاضرين في الجلسة", 400);
  records.sort((a, b) => ids.indexOf(String(a.student)) - ids.indexOf(String(b.student)));
  const payload = await firstAttendees.buildPayload({ session, halaqa, day, records });
  if (design) payload.design = design;
  // «من غير صور»: الكارت في الغرفة ما يحمّلش صور الطلاب
  if (req.body.photos === false) payload.students.forEach((item) => { item.photoVersion = null; });
  const posted = await postToHalaqaRoom({
    halaqaId: halaqa._id, sender: req.user, kind: "first_attendees",
    text: `🌟 أول الحاضرين في حلقة ${halaqa.name} — ${payload.students.length} طالب`, payload, key: firstAttendees.keyFor(session._id),
  });
  if (!posted) throw new AppError("تعذر الإرسال لغرفة الحلقة", 409);
  res.json({ success: true, data: { updated: posted.updated } });
});

exports.decideKnight = catchAsync(async (req, res) => {
  const { session, halaqa } = await loadSession(req.user, req.params.id);
  const changes = {};
  if (req.body.minScore !== undefined) {
    if (!canSetKnightMin(req.user, halaqa)) throw new AppError("إعداد فارس الحلقة لمعلم الحلقة أو الإدارة", 403);
    let minScore;
    try { minScore = knights.parseMinScore(req.body.minScore); } catch (error) { throw new AppError(error.message, 400); }
    await Halaqa.updateOne({ _id: halaqa._id }, { knightMinScore: minScore });
    halaqa.knightMinScore = minScore;
    changes.minScore = minScore;
  }
  if (req.body.students !== undefined || req.body.skip) {
    if (!editAccess(req.user, session, halaqa).canEdit && !reportReview.canPublish(req.user, halaqa)) {
      throw new AppError("اختيار الفارس لمعلم الجلسة أو المشرف", 403);
    }
    if (req.body.skip) {
      session.knight = { status: "skipped", students: [], decidedBy: req.user._id, decidedAt: new Date() };
    } else {
      if (!Array.isArray(req.body.students) || !req.body.students.length) throw new AppError("اختار طالب واحد على الأقل", 400);
      if (req.body.students.length > knights.MAX_KNIGHTS) throw new AppError(`أقصى عدد ${knights.MAX_KNIGHTS} طلاب`, 400);
      const ids = [...new Set(req.body.students.map((id) => assertObjectId(id, "الطالب غير صحيح")))];
      const attended = await FollowUp.countDocuments({ report: session._id, student: { $in: ids }, attendance: { $in: ATTENDED } });
      if (attended !== ids.length) throw new AppError("الفارس لازم يكون من الحاضرين في الجلسة", 400);
      session.knight = { status: "confirmed", students: ids, decidedBy: req.user._id, decidedAt: new Date() };
    }
    await HalaqaReport.updateOne({ _id: session._id }, { knight: session.knight });
    changes.knight = session.knight.status;
    try { await notifyKnights(session, halaqa); } catch (error) { console.error("[knight] parent notify failed:", error.message); }
    // لو التقرير نزل الغرفة خلاص، الكارت ينزل (أو يتحدث) دلوقتي؛ وإلا ينزل مع التقرير
    if (session.status === "completed" && session.roomReport?.status === "published") {
      try { await postKnightCard(session, halaqa, req.user); } catch (error) { console.error("[knight] room card failed:", error.message); }
    }
  }
  if (!Object.keys(changes).length) throw new AppError("مفيش حاجة تتحفظ", 400);
  res.json({
    success: true,
    message: changes.knight === "confirmed" ? "تم اعتماد فارس الحلقة" : changes.knight === "skipped" ? "تمام، مفيش فارس للجلسة دي" : "تم حفظ إعداد فارس الحلقة",
    data: { minScore: halaqa.knightMinScore ?? null, status: session.knight?.status || null, selected: (session.knight?.students || []).map(String) },
  });
});
