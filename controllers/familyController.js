// بيانات الطالب التعليمية لولي الأمر (أبناؤه فقط) وللطالب نفسه (ملفه فقط).
// كل ما يُعرض: جلسات أنهاها المعلم فقط، وبـ Allowlist (بدون ملاحظات داخلية).
const mongoose = require("mongoose");
const Student = require("../models/studentModel");
const FollowUp = require("../models/studentFollowUpModel");
const Homework = require("../models/homeworkModel");
const HalaqaReport = require("../models/halaqaReportModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { assertObjectId } = require("../utils/validation");
const { toParentFollowUp, toParentHomework } = require("../utils/parentView");
const { summarizeRecords, summarizeHomework } = require("../utils/education");
const { formatPortion, surahName, ayahCount, portionAyahs } = require("../utils/quran");
const { today, addDays, parsePeriod, weekdayOf } = require("../utils/dates");
const { effectiveDays } = require("../utils/schedule");
const { studentRecords } = require("./educationController");

const GRADE_LABELS = { excellent: "ممتاز", very_good: "جيد جدًا", good: "جيد", weak: "ضعيف", repeat: "يحتاج إعادة" };
const HALAQA_POPULATE = { path: "halaqa", select: "name teacher schedule days startTime location", populate: { path: "teacher", select: "name" } };

// ===== الملكية =====
async function ownedChild(user, id) {
  const student = await Student.findOne({ _id: assertObjectId(id, "الابن غير موجود"), parent: user._id, active: true })
    .populate(HALAQA_POPULATE);
  if (!student) throw new AppError("الابن غير موجود أو غير مرتبط بحسابك", 404);
  return student;
}

async function selfStudent(user) {
  const student = await Student.findOne({ userAccount: user._id, active: true }).populate(HALAQA_POPULATE);
  if (!student) throw new AppError("لا يوجد ملف طالب نشط مرتبط بهذا الحساب. تواصل مع إدارة المركز.", 403);
  return student;
}

const childOf = (req) => (req.user.role === "student" ? selfStudent(req.user) : ownedChild(req.user, req.params.id));

// الطالب لا يرى الملاحظة الموجهة لولي الأمر
const forViewer = (record, role) => {
  const view = toParentFollowUp(record);
  if (role === "student" && view) delete view.parentNote;
  return view;
};

const asReportRecord = (item) => ({
  ...item,
  report: { day: item.session.day, date: item.session.date, generalTopic: item.session.generalTopic, halaqa: item.session.halaqa, teacher: item.session.teacher },
});

// ===== الواجبات (من جلسات مكتملة فقط) =====
async function homeworkOverview(studentId, { page = 1, limit = 10 } = {}) {
  const [result] = await Homework.aggregate([
    { $match: { student: new mongoose.Types.ObjectId(String(studentId)) } },
    { $lookup: { from: HalaqaReport.collection.name, localField: "session", foreignField: "_id", as: "s", pipeline: [{ $project: { status: 1 } }] } },
    { $match: { "s.status": { $ne: "open" } } },
    {
      $facet: {
        current: [{ $match: { status: "pending" } }, { $sort: { dueDay: 1 } }, { $limit: 20 }],
        history: [{ $match: { status: { $ne: "pending" } } }, { $sort: { dueDay: -1, _id: -1 } }, { $skip: (page - 1) * limit }, { $limit: limit }],
        total: [{ $match: { status: { $ne: "pending" } } }, { $count: "count" }],
        stats: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
      },
    },
  ]);
  const todayDay = today();
  const view = (item) => ({ ...toParentHomework(item), overdue: item.status === "pending" && item.dueDay < todayDay });
  const stats = Object.fromEntries(result.stats.map((row) => [row._id, row.count]));
  const total = result.total[0]?.count || 0;
  return {
    current: result.current.map(view),
    history: result.history.map(view),
    total,
    page,
    pages: Math.max(Math.ceil(total / limit), 1),
    stats: { done: stats.done || 0, partial: stats.partial || 0, not_done: stats.not_done || 0, pending: stats.pending || 0 },
  };
}

// ===== الحضور =====
async function attendanceFor(student, period) {
  const { items } = await studentRecords(student._id, { ...period, onlyCompleted: true });
  const summary = summarizeRecords(items).attendance;
  // جلسات جارية لم يُنهِها المعلم: لا تُعرض ولا تُحسب حتى تكتمل
  const pendingSessions = student.halaqa
    ? await HalaqaReport.countDocuments({ halaqa: student.halaqa._id, status: "open", day: { $gte: period.from, $lte: period.to } })
    : 0;
  return {
    period,
    summary,
    pendingSessions,
    insufficient: items.length === 0,
    records: items.map((item) => ({ id: item._id, day: item.session.day, attendance: item.attendance, halaqa: item.session.halaqa?.name || null })),
  };
}

// ===== التقرير =====
function reportPeriod(query) {
  const todayDay = today();
  if (query.period === "week") return { from: addDays(todayDay, -6), to: todayDay, kind: "week" };
  if (query.period === "last_month") {
    const first = `${todayDay.slice(0, 8)}01`;
    const end = addDays(first, -1);
    return { from: `${end.slice(0, 8)}01`, to: end, kind: "last_month" };
  }
  if (query.from || query.to) return { ...parsePeriod(query), kind: "custom" };
  return { from: `${todayDay.slice(0, 8)}01`, to: todayDay, kind: "month" };
}

async function reportFor(student, period, role) {
  const [{ items }, homework] = await Promise.all([
    studentRecords(student._id, { from: period.from, to: period.to, onlyCompleted: true }),
    Homework.aggregate([
      { $match: { student: student._id, dueDay: { $gte: period.from, $lte: period.to } } },
      { $lookup: { from: HalaqaReport.collection.name, localField: "session", foreignField: "_id", as: "s", pipeline: [{ $project: { status: 1 } }] } },
      { $match: { "s.status": { $ne: "open" } } },
    ]),
  ]);
  const summary = summarizeRecords(items);
  const grades = { excellent: 0, very_good: 0, good: 0, weak: 0, repeat: 0 };
  items.forEach((item) => [item.memorization?.grade, item.review?.grade, item.overallGrade].forEach((grade) => {
    if (grades[grade] !== undefined) grades[grade] += 1;
  }));
  const portionRows = (field) => items.filter((item) => item[field]?.surah).map((item) => ({
    day: item.session.day, text: formatPortion(item[field]), ayahs: portionAyahs(item[field]), grade: GRADE_LABELS[item[field].grade] || null,
  }));
  return {
    period,
    insufficient: items.length === 0,
    sessions: items.length,
    attendance: summary.attendance,
    memorization: { ...summary.memorization, items: portionRows("memorization") },
    review: { ...summary.review, items: portionRows("review") },
    grades: Object.values(grades).some(Boolean) ? grades : null,
    homework: homework.length ? summarizeHomework(homework, today()) : null,
    // ملاحظات المعلم الموجهة لولي الأمر فقط (parentNote) — لا تظهر للطالب
    notes: role === "parent"
      ? items.filter((item) => item.parentNote).slice(0, 5).map((item) => ({ day: item.session.day, note: item.parentNote }))
      : [],
  };
}

// ===== الحفظ والتقدم =====
function coverage(ranges) {
  const sorted = ranges.map(([a, b]) => [Math.min(a, b), Math.max(a, b)]).sort((x, y) => x[0] - y[0]);
  let total = 0;
  let current = null;
  sorted.forEach(([a, b]) => {
    if (!current || a > current[1] + 1) {
      if (current) total += current[1] - current[0] + 1;
      current = [a, b];
    } else current[1] = Math.max(current[1], b);
  });
  if (current) total += current[1] - current[0] + 1;
  return total;
}

async function progressFor(student) {
  const { items } = await studentRecords(student._id, { onlyCompleted: true, limit: 2000 });
  const bySurah = new Map();
  items.forEach((item) => {
    const portion = item.memorization;
    if (!portion?.surah || !portion.fromAyah || !portion.toAyah) return;
    if (!bySurah.has(portion.surah)) bySurah.set(portion.surah, { ranges: [], lastDay: item.session.day, firstDay: item.session.day });
    const entry = bySurah.get(portion.surah);
    entry.ranges.push([portion.fromAyah, portion.toAyah]);
    entry.firstDay = item.session.day < entry.firstDay ? item.session.day : entry.firstDay;
  });
  const surahs = [...bySurah.entries()].map(([surah, entry]) => {
    const total = ayahCount(surah);
    const recorded = Math.min(coverage(entry.ranges), total);
    const flat = entry.ranges.flat();
    return {
      surah, name: surahName(surah), totalAyahs: total, recordedAyahs: recorded,
      fromAyah: Math.min(...flat), toAyah: Math.max(...flat),
      complete: recorded >= total, firstDay: entry.firstDay, lastDay: entry.lastDay,
    };
  }).sort((a, b) => (a.lastDay < b.lastDay ? 1 : -1));

  const latestMemorization = items.find((item) => item.memorization?.surah);
  const recentReviews = items.filter((item) => item.review?.surah).slice(0, 5)
    .map((item) => ({ day: item.session.day, text: formatPortion(item.review), grade: GRADE_LABELS[item.review.grade] || null }));
  const since = addDays(today(), -29);
  const last30 = summarizeRecords(items.filter((item) => item.session.day >= since));
  const excellent = items.filter((item) => item.session.day >= since && [item.memorization?.grade, item.review?.grade].includes("excellent")).length;

  return {
    memorizedJuz: student.memorizedJuz || null,
    level: student.level || null,
    lastPosition: latestMemorization ? {
      day: latestMemorization.session.day,
      text: formatPortion(latestMemorization.memorization),
      portion: { surah: latestMemorization.memorization.surah, fromAyah: latestMemorization.memorization.fromAyah, toAyah: latestMemorization.memorization.toAyah },
    } : null,
    surahs,
    recentReviews,
    last30: {
      from: since,
      sessions: last30.recordedSessions,
      attended: last30.attendance.present + last30.attendance.late,
      memorizedAyahs: last30.memorization.ayahs,
      reviewedAyahs: last30.review.ayahs,
      excellent,
    },
    // إنجازات من بيانات مسجلة فعلًا: سور اكتمل تسجيل حفظها
    achievements: surahs.filter((item) => item.complete).map((item) => ({ text: `أتم حفظ سورة ${item.name}`, day: item.lastDay })),
    insufficient: items.length === 0,
  };
}

function nextSessionDay(halaqa) {
  const days = effectiveDays(halaqa);
  if (!days.length) return null;
  const todayDay = today();
  for (let offset = 0; offset <= 7; offset += 1) {
    const candidate = addDays(todayDay, offset);
    if (days.includes(weekdayOf(candidate))) return candidate;
  }
  return null;
}

// ===== Endpoints =====
const pageOf = (query) => Math.min(Math.max(Number.parseInt(query.page, 10) || 1, 1), 1000);

exports.getAttendance = catchAsync(async (req, res) => {
  const student = await childOf(req);
  res.json({ success: true, data: await attendanceFor(student, parsePeriod(req.query, { defaultDays: 30 })) });
});

exports.getHomework = catchAsync(async (req, res) => {
  const student = await childOf(req);
  res.json({ success: true, data: await homeworkOverview(student._id, { page: pageOf(req.query) }) });
});

exports.getReport = catchAsync(async (req, res) => {
  const student = await childOf(req);
  res.json({ success: true, data: await reportFor(student, reportPeriod(req.query), req.user.role) });
});

exports.getProgress = catchAsync(async (req, res) => {
  const student = await childOf(req);
  res.json({ success: true, data: await progressFor(student) });
});

// POST /parent/homework/:id/done أو /student/homework/:id/done { done } — إبلاغ بالإنجاز فقط.
// لا يغيّر حالة الواجب التي يسجلها المعلم ولا أي تقييم.
exports.markHomeworkDone = catchAsync(async (req, res) => {
  const id = assertObjectId(req.params.id, "الواجب غير موجود");
  const homework = await Homework.findById(id).populate("session", "status").lean();
  if (!homework || homework.session?.status === "open") throw new AppError("الواجب غير موجود", 404);
  const owner = req.user.role === "student"
    ? await Student.exists({ _id: homework.student, userAccount: req.user._id, active: true })
    : await Student.exists({ _id: homework.student, parent: req.user._id, active: true });
  if (!owner) throw new AppError("الواجب غير موجود", 404);
  const done = req.body?.done !== false;
  const updated = await Homework.findOneAndUpdate(
    { _id: id, status: "pending" },
    { $set: { selfDoneAt: done ? new Date() : null, selfDoneBy: done ? req.user.role : null } },
    { new: true },
  ).lean();
  if (!updated) throw new AppError("راجع المعلم هذا الواجب بالفعل، فلا يمكن تغييره.", 409);
  res.json({ success: true, message: done ? "تم تسجيل إنجاز الواجب. سيراجعه المعلم في الجلسة القادمة." : "تم إلغاء تسجيل الإنجاز", data: toParentHomework(updated) });
});

// GET /student/home — الصفحة الرئيسية للطالب
exports.getStudentHome = catchAsync(async (req, res) => {
  const student = await selfStudent(req.user);
  const [{ items }, homework, progress] = await Promise.all([
    studentRecords(student._id, { onlyCompleted: true, limit: 1 }),
    homeworkOverview(student._id, { limit: 3 }),
    progressFor(student),
  ]);
  const last = items[0] ? forViewer(asReportRecord(items[0]), "student") : null;
  res.json({
    success: true,
    data: {
      student: {
        name: student.fullName,
        halaqa: student.halaqa?.name || null,
        teacher: student.halaqa?.teacher?.name || null,
        schedule: student.halaqa?.schedule || [],
        startTime: student.halaqa?.startTime || null,
        nextSessionDay: student.halaqa ? nextSessionDay(student.halaqa) : null,
      },
      lastFollowUp: last,
      homework: { current: homework.current, recent: homework.history },
      progress: { lastPosition: progress.lastPosition, last30: progress.last30, memorizedJuz: progress.memorizedJuz, achievements: progress.achievements.slice(0, 3) },
    },
  });
});

module.exports.helpers = { ownedChild, selfStudent, homeworkOverview, progressFor, coverage, nextSessionDay };
