const Student = require("../models/studentModel");
const Halaqa = require("../models/halaqaModel");
const User = require("../models/userModel");
const HalaqaReport = require("../models/halaqaReportModel");
const FollowUp = require("../models/studentFollowUpModel");
const Subscription = require("../models/subscriptionModel");
const catchAsync = require("../utils/catchAsync");
const { summarizeAttendance } = require("../utils/progress");
const { summarizeSubscription } = require("../utils/subscriptionStatus");
const { ledgersFor } = require("../utils/financeLedger");
const AuditLog = require("../models/auditLogModel");
const ParentRequest = require("../models/requestModel");
const AppError = require("../utils/appError");
const { studentsInPrograms } = require("../utils/enrollment");
const { assertObjectId } = require("../utils/validation");
const { today, addDays, weekdayOf, parsePeriod, assertDay } = require("../utils/dates");
const { effectiveDays } = require("../utils/schedule");
const { summarizeRecords } = require("../utils/education");
const education = require("./educationController");
const { helpers: { sessionCounts } } = require("./sessionController");

const DAY = 24 * 60 * 60 * 1000;
const REPORT_STALE_DAYS = 7;

// GET /api/admin/overview — أرقام لوحة إدارة المركز
exports.getOverview = catchAsync(async (req, res) => {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const since30 = new Date(now.getTime() - 30 * DAY);
  const staleSince = new Date(now.getTime() - REPORT_STALE_DAYS * DAY);

  const [
    totalStudents,
    newStudentsThisMonth,
    studentsWithoutHalaqa,
    teachersCount,
    halaqas,
    studentCounts,
    lastReports,
    recentReports,
    subscriptions,
    activeStudentIds,
  ] = await Promise.all([
    Student.countDocuments({ active: true }),
    Student.countDocuments({ active: true, createdAt: { $gte: monthStart } }),
    Student.countDocuments({ active: true, halaqa: null }),
    User.countDocuments({ role: "teacher", active: true }),
    Halaqa.find({ active: true }).populate("teacher", "name").sort("name"),
    Student.aggregate([
      { $match: { active: true, halaqa: { $ne: null } } },
      { $group: { _id: "$halaqa", count: { $sum: 1 } } },
    ]),
    HalaqaReport.aggregate([{ $group: { _id: "$halaqa", lastReportDate: { $max: "$date" } } }]),
    HalaqaReport.find({ date: { $gte: since30 } }).select("_id"),
    Subscription.find(),
    Student.distinct("_id", { active: true }),
  ]);

  const followUps = await FollowUp.find({ report: { $in: recentReports.map((item) => item._id) } }).select("attendance");
  const attendance = summarizeAttendance(followUps);

  const countMap = new Map(studentCounts.map((item) => [String(item._id), item.count]));
  const reportMap = new Map(lastReports.map((item) => [String(item._id), item.lastReportDate]));
  const halaqaRows = halaqas.map((halaqa) => {
    const lastReportDate = reportMap.get(String(halaqa._id)) || null;
    return {
      id: halaqa._id,
      name: halaqa.name,
      teacher: halaqa.teacher?.name || "غير محدد",
      studentsCount: countMap.get(String(halaqa._id)) || 0,
      lastReportDate,
      needsFollowUp: !lastReportDate || new Date(lastReportDate) < staleSince,
    };
  });

  const activeSet = new Set(activeStudentIds.map(String));
  const subscriptionCounts = { active: 0, due: 0, overdue: 0, suspended: 0, expired: 0 };
  let totalDue = 0;
  const activeSubs = subscriptions.filter((item) => activeSet.has(String(item.student)));
  const ledgers = await ledgersFor(activeSubs.map((item) => item.student));
  activeSubs.forEach((item) => {
    // المستحق من الدفتر المالي متى وُجدت مستحقات، وإلا التقدير من موعد التجديد
    const summary = summarizeSubscription(item, [], now, ledgers.get(String(item.student)));
    subscriptionCounts[summary.status] += 1;
    totalDue = Math.round((totalDue + summary.dueAmount) * 100) / 100;
  });
  const withoutSubscription = activeSet.size - subscriptions.filter((item) => activeSet.has(String(item.student))).length;

  const staleHalaqas = halaqaRows.filter((item) => item.needsFollowUp);
  const operations = await operationsOverview(halaqas, countMap);

  res.json({
    success: true,
    data: {
      metrics: {
        totalStudents,
        newStudentsThisMonth,
        activeHalaqas: halaqas.length,
        teachersCount,
        attendancePercent: attendance.percent,
        attendanceRecorded: attendance.recorded,
        studentsWithoutHalaqa,
      },
      subscriptions: { ...subscriptionCounts, withoutSubscription, totalDue },
      attention: {
        staleHalaqas: staleHalaqas.map(({ id, name, lastReportDate }) => ({ id, name, lastReportDate })),
        studentsWithoutHalaqa,
        overdueSubscriptions: subscriptionCounts.overdue,
        dueSubscriptions: subscriptionCounts.due,
      },
      halaqas: halaqaRows,
      operations,
      generatedAt: now,
    },
  });
});

// ===== لوحة التشغيل: جلسات اليوم + "يحتاج إلى متابعة" (كل بند يقود لإجراء) =====
async function operationsOverview(halaqas, countMap) {
  const todayDay = today();
  const ids = halaqas.map((item) => item._id);
  const [recent, monthSessions, unassigned, inactiveTeacherHalaqas, supervisorsCount, noSupervisor, idleTeachers, pendingParents] = await Promise.all([
    education.sessionsInPeriod({ halaqa: { $in: ids } }, addDays(todayDay, -7), todayDay),
    education.sessionsInPeriod({ halaqa: { $in: ids } }, addDays(todayDay, -29), todayDay),
    studentsInPrograms().then((ids) => Student.countDocuments({ active: true, halaqa: null, _id: { $nin: ids } })),
    Halaqa.find({ active: true }).populate({ path: "teacher", select: "name active", match: { active: false } }).select("name teacher").lean()
      .then((list) => list.filter((item) => item.teacher)),
    User.countDocuments({ role: "supervisor", active: true }),
    Halaqa.countDocuments({ active: true, supervisor: null }),
    User.countDocuments({ role: "teacher", active: true, _id: { $nin: await Halaqa.distinct("teacher", { active: true }) } }),
    User.countDocuments({ role: "parent", active: true, mustChangePassword: true }),
  ]);
  const weekday = weekdayOf(todayDay);
  const todaySessions = recent.filter((item) => item.day === todayDay);
  const planned = halaqas.filter((h) => effectiveDays(h).includes(weekday) || todaySessions.some((s) => String(s.halaqa) === String(h._id)));
  const statusOf = (h) => todaySessions.find((s) => String(s.halaqa) === String(h._id))?.status || null;
  const unfinished = recent.filter((item) => item.status === "open" && item.day < todayDay);
  const missing = halaqas.reduce((sum, h) => {
    const days = new Set(recent.filter((s) => String(s.halaqa) === String(h._id)).map((s) => s.day));
    return sum + (education.missingDays(h, days, addDays(todayDay, -7), addDays(todayDay, -1))?.length || 0);
  }, 0);
  const absentees = await education.frequentAbsentees(monthSessions.map((item) => item._id));
  // حلقات نشطة عمرها ما سجلت جلسة على المنصة (المعلم لسه بيستخدم الجروب)
  const everRecorded = new Set((await HalaqaReport.distinct("halaqa", { halaqa: { $in: ids } })).map(String));
  const neverRecorded = halaqas.filter((h) => !everRecorded.has(String(h._id)));

  const { OVERDUE_HOURS, overdueCutoff, WAITING_STATUSES } = require("./requestController").helpers;
  const [newRequests, overdueRequests] = await Promise.all([
    ParentRequest.countDocuments({ status: "new" }),
    ParentRequest.countDocuments({ status: { $in: WAITING_STATUSES }, waitingSince: { $lte: overdueCutoff() } }),
  ]);

  const attention = [];
  const add = (key, count, title, text, path, tone = "warning") => { if (count) attention.push({ key, count, title, text, path, tone }); };
  add("overdueRequests", overdueRequests, "طلبات أولياء أمور متأخرة", `${overdueRequests} طلب ينتظر ردًا منذ أكثر من ${OVERDUE_HOURS} ساعة`, "/dashboard/requests?view=overdue", "danger");
  add("newRequests", newRequests, "طلبات جديدة من أولياء الأمور", `${newRequests} طلب لم تبدأ مراجعته`, "/dashboard/requests?view=new", "warning");
  add("unassigned", unassigned, "طلاب غير موزعين", `${unassigned} طالب نشط بدون حلقة`, "/dashboard/admin/students?halaqa=none", "warning");
  add("unfinished", unfinished.length, "جلسات لم تُستكمل", `${unfinished.length} جلسة مفتوحة من أيام سابقة`, `/dashboard/sessions/${unfinished[0]?._id}`, "warning");
  add("missing", missing, "جلسات لم تُسجّل", `${missing} يوم مجدول بدون جلسة خلال آخر 7 أيام`, "/dashboard/reports?kind=admin", "warning");
  add("neverRecorded", neverRecorded.length, "حلقات لسه ماسجلتش ولا جلسة", neverRecorded.map((h) => h.name).slice(0, 4).join("، ") + (neverRecorded.length > 4 ? ` و${neverRecorded.length - 4} غيرهم` : ""), `/dashboard/admin/circles/${neverRecorded[0]?._id}`, "danger");
  add("absences", absentees.length, "طلاب يتكرر غيابهم", `${absentees.length} طالب غاب بدون عذر ${education.FREQUENT_ABSENCE_MIN} مرات أو أكثر خلال 30 يومًا`, "/dashboard/reports?kind=admin", "danger");
  add("inactiveTeacher", inactiveTeacherHalaqas.length, "حلقات معلمها متوقف", inactiveTeacherHalaqas.map((h) => h.name).slice(0, 3).join("، "), `/dashboard/admin/circles/${inactiveTeacherHalaqas[0]?._id}`, "danger");
  add("idleTeachers", idleTeachers, "معلمون بدون حلقات", `${idleTeachers} معلم نشط بدون حلقة نشطة`, "/dashboard/admin/teachers?withoutHalaqas=true", "info");
  // تعيين المشرف مطلوب فقط لو المركز يستخدم المشرفين
  if (supervisorsCount) add("noSupervisor", noSupervisor, "حلقات بدون مشرف", `${noSupervisor} حلقة نشطة بدون مشرف`, "/dashboard/admin/circles?supervisor=none", "info");
  add("pendingParents", pendingParents, "أولياء أمور لم يغيروا كلمة المرور المؤقتة", `${pendingParents} حساب — تأكد من وصول بيانات الدخول لهم`, "/dashboard/admin/parents?passwordPending=true", "info");

  return {
    today: {
      day: todayDay,
      planned: planned.length,
      completed: planned.filter((h) => statusOf(h) === "completed").length,
      open: planned.filter((h) => statusOf(h) === "open").length,
      notStarted: planned.filter((h) => !statusOf(h)).length,
      halaqas: planned.map((h) => ({
        _id: h._id, name: h.name, teacher: h.teacher?.name ?? null, students: countMap.get(String(h._id)) || 0,
        status: statusOf(h) || "not_started", sessionId: todaySessions.find((s) => String(s.halaqa) === String(h._id))?._id ?? null,
      })),
    },
    attention,
  };
}

// GET /api/admin/reports?from&to&halaqa&teacher&supervisor&status=active|inactive|all
exports.getAdminReport = catchAsync(async (req, res) => {
  const period = parsePeriod(req.query);
  const halaqaFilter = {};
  if (typeof req.query.halaqa === "string" && req.query.halaqa) halaqaFilter._id = assertObjectId(req.query.halaqa, "الحلقة غير صحيحة");
  if (typeof req.query.teacher === "string" && req.query.teacher) halaqaFilter.teacher = assertObjectId(req.query.teacher, "المعلم غير صحيح");
  if (typeof req.query.supervisor === "string" && req.query.supervisor) halaqaFilter.supervisor = assertObjectId(req.query.supervisor, "المشرف غير صحيح");
  const status = ["active", "inactive", "all"].includes(req.query.status) ? req.query.status : "active";
  const studentStatus = status === "all" ? {} : { active: status === "active" };
  const scoped = Object.keys(halaqaFilter).length > 0;

  const halaqas = await Halaqa.find({ ...halaqaFilter, ...(scoped ? {} : { active: true }) })
    .populate("teacher", "name active").populate("supervisor", "name").sort("name").lean();
  const ids = halaqas.map((h) => h._id);
  const [studentCounts, unassigned, sessions] = await Promise.all([
    Student.aggregate([{ $match: { halaqa: { $in: ids }, ...studentStatus } }, { $group: { _id: "$halaqa", count: { $sum: 1 } } }]),
    scoped ? null : Student.countDocuments({ halaqa: null, ...studentStatus }),
    education.sessionsInPeriod({ halaqa: { $in: ids } }, period.from, period.to),
  ]);
  const countMap = new Map(studentCounts.map((row) => [String(row._id), row.count]));
  const sessionIds = sessions.map((item) => item._id);
  const [records, absentees] = await Promise.all([
    FollowUp.find({ report: { $in: sessionIds } }).select("report attendance memorization review").lean(),
    education.frequentAbsentees(sessionIds),
  ]);
  const halaqaOfSession = new Map(sessions.map((item) => [String(item._id), String(item.halaqa)]));

  const halaqaRows = halaqas.map((h) => {
    const key = String(h._id);
    const own = sessions.filter((item) => String(item.halaqa) === key);
    const ownRecords = records.filter((r) => halaqaOfSession.get(String(r.report)) === key);
    const summary = summarizeRecords(ownRecords);
    return {
      _id: h._id,
      name: h.name,
      active: h.active,
      teacher: h.teacher ? { _id: h.teacher._id, name: h.teacher.name, active: h.teacher.active } : null,
      supervisor: h.supervisor ? { _id: h.supervisor._id, name: h.supervisor.name } : null,
      students: countMap.get(key) || 0,
      sessions: { total: own.length, completed: own.filter((s) => s.status === "completed").length, open: own.filter((s) => s.status === "open").length },
      missingSessions: education.missingDays(h, new Set(own.map((s) => s.day)), period.from, period.to)?.length ?? null,
      attendancePercent: summary.attendance.percent,
      memorizationAyahs: summary.memorization.ayahs,
      reviewAyahs: summary.review.ayahs,
    };
  });

  const teacherMap = new Map();
  halaqaRows.forEach((row) => {
    if (!row.teacher) return;
    const key = String(row.teacher._id);
    if (!teacherMap.has(key)) teacherMap.set(key, { ...row.teacher, halaqas: 0, students: 0, sessions: 0 });
    const t = teacherMap.get(key);
    t.halaqas += 1; t.students += row.students; t.sessions += row.sessions.total;
  });
  const totals = summarizeRecords(records);
  res.json({
    success: true,
    data: {
      period,
      filters: { halaqa: halaqaFilter._id ?? null, teacher: halaqaFilter.teacher ?? null, supervisor: halaqaFilter.supervisor ?? null, status },
      insufficient: sessions.length === 0,
      distribution: {
        halaqas: halaqaRows.length,
        students: halaqaRows.reduce((sum, row) => sum + row.students, 0),
        unassigned,
      },
      sessions: {
        total: sessions.length,
        completed: sessions.filter((s) => s.status === "completed").length,
        open: sessions.filter((s) => s.status === "open").length,
        missing: halaqaRows.reduce((sum, row) => sum + (row.missingSessions || 0), 0),
      },
      attendance: totals.attendance,
      memorization: totals.memorization,
      review: totals.review,
      halaqas: halaqaRows,
      teachers: [...teacherMap.values()].sort((a, b) => b.students - a.students),
      frequentAbsentees: absentees,
      definitions: {
        frequentAbsence: `غاب بدون عذر ${education.FREQUENT_ABSENCE_MIN} مرات أو أكثر في الفترة`,
        missingSessions: "أيام الحلقة المجدولة (حتى أمس) التي لم تُسجّل لها جلسة",
        attendance: "(حاضر + متأخر) ÷ كل حالات الحضور المسجلة",
      },
    },
  });
});

// GET /api/admin/audit?action=&entityType=&entity=&actor=&from=&to=&page=&limit=
exports.getAuditLog = catchAsync(async (req, res) => {
  const filter = {};
  if (typeof req.query.action === "string" && req.query.action) {
    filter.action = req.query.action.endsWith(".") ? { $regex: `^${req.query.action.replace(/[^a-z_.]/g, "")}` } : req.query.action;
  }
  if (typeof req.query.entityType === "string" && req.query.entityType) filter["entity.type"] = req.query.entityType;
  if (typeof req.query.entity === "string" && req.query.entity) {
    const id = assertObjectId(req.query.entity, "السجل غير صحيح");
    filter.$or = [{ "entity.id": id }, { "meta.studentIds": id }];
  }
  if (typeof req.query.actor === "string" && req.query.actor) filter.actor = assertObjectId(req.query.actor, "المستخدم غير صحيح");
  if (req.query.from || req.query.to) {
    filter.createdAt = {};
    if (req.query.from) filter.createdAt.$gte = new Date(`${assertDay(req.query.from)}T00:00:00+02:00`);
    // حدود اليوم بتوقيت المركز (القاهرة +02:00؛ فرق ساعة محتمل في التوقيت الصيفي)
    if (req.query.to) filter.createdAt.$lt = new Date(`${addDays(assertDay(req.query.to), 1)}T00:00:00+02:00`);
  }
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 30, 1), 100);
  const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
  const [total, items] = await Promise.all([
    AuditLog.countDocuments(filter),
    AuditLog.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
  ]);
  if (page > 1 && !items.length && total) throw new AppError("الصفحة غير موجودة", 404);
  res.json({ success: true, results: items.length, total, page, pages: Math.ceil(total / limit), data: items });
});
