// لوحة المعلم/المشرف، الملف التعليمي للطالب، والتقارير التعليمية.
// كل الأرقام محسوبة من السجلات الفعلية؛ لو البيانات غير كافية يرجع insufficient بدل أرقام مضللة.
const mongoose = require("mongoose");
const Halaqa = require("../models/halaqaModel");
const HalaqaReport = require("../models/halaqaReportModel");
const FollowUp = require("../models/studentFollowUpModel");
const Student = require("../models/studentModel");
const Homework = require("../models/homeworkModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { assertObjectId } = require("../utils/validation");
const { halaqaFilterFor, scopedHalaqaIds, canAccessHalaqa } = require("../utils/scope");
const { enrolledCounts, enrolledStudentIds, hasGroupEnrollment } = require("../utils/enrollment");
const { effectiveDays } = require("../utils/schedule");
const {
  today, addDays, dateFromDay, weekdayOf, parsePeriod, dayOf,
} = require("../utils/dates");
const { sessionDay, summarizeRecords, summarizeHomework } = require("../utils/education");
const { helpers: { sessionCounts } } = require("./sessionController");

const MISSING_LOOKBACK_DAYS = 7;
// تعريف "متكرر الغياب": غاب بدون عذر 3 مرات أو أكثر في الفترة (افتراضيًا آخر 30 يومًا)
const FREQUENT_ABSENCE_MIN = 3;

// الطلاب متكررو الغياب في جلسات معينة (استعلام واحد)
async function frequentAbsentees(sessionIds, min = FREQUENT_ABSENCE_MIN) {
  if (!sessionIds.length) return [];
  const rows = await FollowUp.aggregate([
    { $match: { report: { $in: sessionIds }, attendance: "absent" } },
    { $group: { _id: "$student", absences: { $sum: 1 } } },
    { $match: { absences: { $gte: min } } },
    { $sort: { absences: -1 } },
    { $limit: 100 },
    { $lookup: { from: "students", localField: "_id", foreignField: "_id", as: "student", pipeline: [{ $project: { fullName: 1, halaqa: 1, active: 1 } }] } },
    { $unwind: "$student" },
    { $lookup: { from: "halaqas", localField: "student.halaqa", foreignField: "_id", as: "halaqa", pipeline: [{ $project: { name: 1 } }] } },
  ]);
  return rows.map((row) => ({
    student: { _id: row._id, fullName: row.student.fullName, active: row.student.active },
    halaqa: row.halaqa[0] ? { _id: row.halaqa[0]._id, name: row.halaqa[0].name } : null,
    absences: row.absences,
  }));
}

// الجلسات في فترة (بما فيها الجلسات القديمة بدون حقل day)
async function sessionsInPeriod(filter, from, to) {
  const list = await HalaqaReport.find({
    ...filter,
    $or: [
      { day: { $gte: from, $lte: to } },
      { day: { $exists: false }, date: { $gte: dateFromDay(addDays(from, -1)), $lte: dateFromDay(addDays(to, 1)) } },
    ],
  }).lean();
  return list
    .map((session) => ({ ...session, day: sessionDay(session), status: session.status || "completed" }))
    .filter((session) => session.day >= from && session.day <= to)
    .sort((a, b) => (a.day < b.day ? 1 : -1));
}

// الأيام المجدولة للحلقة في فترة (حتى اليوم) بدون جلسة مسجلة
function missingDays(halaqa, sessionDays, from, to) {
  const days = effectiveDays(halaqa);
  if (!days.length) return null;
  const created = dayOf(halaqa.createdAt || new Date(0));
  const end = to < today() ? to : addDays(today(), -1);
  const missing = [];
  for (let day = from > created ? from : created; day <= end; day = addDays(day, 1)) {
    if (days.includes(weekdayOf(day)) && !sessionDays.has(day)) missing.push(day);
  }
  return missing;
}

async function studentInScope(user, id) {
  const student = await Student.findById(assertObjectId(id))
    .populate({ path: "halaqa", select: "name teacher supervisor active", populate: { path: "teacher", select: "name" } })
    .lean();
  if (!student) throw new AppError("الطالب غير موجود أو ليس ضمن صلاحياتك", 404);
  if (user.role === "admin") return student;
  const ids = await scopedHalaqaIds(user);
  const inHalaqa = student.halaqa && ids.some((item) => String(item) === String(student.halaqa._id));
  if (!inHalaqa && !(await hasGroupEnrollment(student._id, ids))) {
    throw new AppError("الطالب غير موجود أو ليس ضمن صلاحياتك", 404);
  }
  return student;
}

// GET /api/teacher/overview — "ماذا أحتاج أن أنجز الآن؟" للمعلم والمشرف
exports.getOverview = catchAsync(async (req, res) => {
  const filter = halaqaFilterFor(req.user);
  const halaqas = await Halaqa.find({ ...filter, active: true }).populate("teacher", "name").sort("startTime name").lean();
  const ids = halaqas.map((item) => item._id);
  const todayDay = today();
  const since = addDays(todayDay, -MISSING_LOOKBACK_DAYS);

  const [studentCounts, recentSessions, overdue, enrolledFor] = await Promise.all([
    Student.aggregate([
      { $match: { halaqa: { $in: ids }, active: true } },
      { $group: { _id: "$halaqa", count: { $sum: 1 } } },
    ]),
    sessionsInPeriod({ halaqa: { $in: ids } }, since, todayDay),
    Homework.aggregate([
      { $match: { halaqa: { $in: ids }, status: "pending", dueDay: { $lt: todayDay } } },
      { $group: { _id: "$halaqa", count: { $sum: 1 } } },
    ]),
    enrolledCounts(ids),
  ]);
  const countMap = new Map(studentCounts.map((item) => [String(item._id), item.count + enrolledFor(item._id)]));
  ids.forEach((id) => { if (!countMap.has(String(id)) && enrolledFor(id)) countMap.set(String(id), enrolledFor(id)); });
  const overdueMap = new Map(overdue.map((item) => [String(item._id), item.count]));
  const todaySessions = recentSessions.filter((item) => item.day === todayDay);
  const countsFor = await sessionCounts(todaySessions.map((item) => item._id));
  const weekday = weekdayOf(todayDay);

  const halaqaRows = halaqas.map((halaqa) => {
    const key = String(halaqa._id);
    const session = todaySessions.find((item) => String(item.halaqa) === key) || null;
    const days = effectiveDays(halaqa);
    const studentsCount = countMap.get(key) || 0;
    const counts = session ? countsFor(session._id) : null;
    return {
      _id: halaqa._id,
      name: halaqa.name,
      teacher: halaqa.teacher ? { _id: halaqa.teacher._id, name: halaqa.teacher.name } : null,
      schedule: halaqa.schedule || [],
      days,
      startTime: halaqa.startTime || null,
      studentsCount,
      scheduledToday: days.includes(weekday),
      today: session
        ? { sessionId: session._id, status: session.status, recorded: counts.recorded, attended: counts.present + counts.late }
        : null,
      overdueHomework: overdueMap.get(key) || 0,
    };
  });

  const sessionDaysBy = new Map();
  recentSessions.forEach((item) => {
    const key = String(item.halaqa);
    if (!sessionDaysBy.has(key)) sessionDaysBy.set(key, new Set());
    sessionDaysBy.get(key).add(item.day);
  });
  const missing = halaqas.flatMap((halaqa) => (missingDays(halaqa, sessionDaysBy.get(String(halaqa._id)) || new Set(), since, addDays(todayDay, -1)) || [])
    .map((day) => ({ halaqa: { _id: halaqa._id, name: halaqa.name }, teacher: halaqa.teacher?.name || null, day })));
  const unfinished = recentSessions
    .filter((item) => item.status === "open" && item.day < todayDay)
    .map((item) => ({ sessionId: item._id, day: item.day, halaqa: { _id: item.halaqa, name: halaqas.find((h) => String(h._id) === String(item.halaqa))?.name } }));

  const todayList = halaqaRows.filter((row) => row.scheduledToday || row.today);

  // متابعة إضافية (المشرف يحتاجها أساسًا): غياب متكرر، جلسات حضورها ناقص، ملاحظات داخلية حديثة، معلمو النطاق
  const absenceSessions = await sessionsInPeriod({ halaqa: { $in: ids } }, addDays(todayDay, -29), todayDay);
  const recentDone = recentSessions.filter((item) => item.day < todayDay);
  const recentCounts = await sessionCounts(recentDone.map((item) => item._id));
  const incompleteAttendance = recentDone
    .map((item) => ({ item, counts: recentCounts(item._id), expected: countMap.get(String(item.halaqa)) || 0 }))
    .filter(({ counts, expected }) => expected > 0 && counts.recorded < expected)
    .map(({ item, counts, expected }) => ({
      sessionId: item._id, day: item.day, recorded: counts.recorded, expected,
      halaqa: { _id: item.halaqa, name: halaqas.find((h) => String(h._id) === String(item.halaqa))?.name },
    }));
  const [absentees, notes] = await Promise.all([
    frequentAbsentees(absenceSessions.map((item) => item._id)),
    req.user.role === "supervisor"
      ? FollowUp.find({ report: { $in: recentSessions.map((item) => item._id) }, teacherNotes: { $nin: [null, ""] } })
        .sort({ updatedAt: -1 }).limit(10).populate("student", "fullName").select("teacherNotes student report updatedAt").lean()
      : [],
  ]);
  const teachers = req.user.role === "supervisor"
    ? [...new Map(halaqaRows.filter((row) => row.teacher).map((row) => [String(row.teacher._id), row.teacher])).values()].map((teacher) => {
      const own = halaqaRows.filter((row) => String(row.teacher?._id) === String(teacher._id));
      const ownIds = new Set(own.map((row) => String(row._id)));
      const lastDay = recentSessions.filter((item) => ownIds.has(String(item.halaqa))).map((item) => item.day).sort().pop() || null;
      return { ...teacher, halaqas: own.map((row) => row.name), students: own.reduce((sum, row) => sum + row.studentsCount, 0), lastSessionDay: lastDay };
    })
    : [];

  res.json({
    success: true,
    data: {
      today: todayDay,
      totals: {
        halaqas: halaqaRows.length,
        students: halaqaRows.reduce((sum, row) => sum + row.studentsCount, 0),
        todayPlanned: todayList.length,
        todayCompleted: todayList.filter((row) => row.today?.status === "completed").length,
      },
      todayHalaqas: todayList,
      halaqas: halaqaRows,
      needsAction: {
        missingSessions: missing.sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, 20),
        unfinishedSessions: unfinished,
        overdueHomework: halaqaRows.filter((row) => row.overdueHomework).map((row) => ({ halaqa: { _id: row._id, name: row.name }, count: row.overdueHomework })),
        frequentAbsences: absentees,
        incompleteAttendance,
        recentInternalNotes: notes.map((note) => ({
          sessionId: note.report, student: note.student?.fullName ?? null, note: note.teacherNotes, at: note.updatedAt,
          day: recentSessions.find((item) => String(item._id) === String(note.report))?.day ?? null,
        })),
      },
      teachers,
      definitions: { frequentAbsence: `غاب بدون عذر ${FREQUENT_ABSENCE_MIN} مرات أو أكثر خلال آخر 30 يومًا` },
    },
  });
});

// سجلات طالب مع جلساتها (الأحدث أولًا). onlyCompleted لولي الأمر
async function studentRecords(studentId, { from, to, onlyCompleted = false, skip = 0, limit = 1000 } = {}) {
  const match = {};
  if (from) match["session.day"] = { $gte: from, $lte: to };
  if (onlyCompleted) match["session.status"] = { $ne: "open" };
  const pipeline = [
    { $match: { student: new mongoose.Types.ObjectId(String(studentId)) } },
    { $lookup: { from: HalaqaReport.collection.name, localField: "report", foreignField: "_id", as: "session" } },
    { $unwind: "$session" },
    // الجلسات القديمة بدون day: نشتقه من التاريخ (توقيت المركز)
    {
      $addFields: {
        "session.day": { $ifNull: ["$session.day", { $dateToString: { date: "$session.date", format: "%Y-%m-%d", timezone: process.env.CENTER_TIMEZONE || "Africa/Cairo" } }] },
        "session.status": { $ifNull: ["$session.status", "completed"] },
      },
    },
    ...(Object.keys(match).length ? [{ $match: match }] : []),
    { $sort: { "session.date": -1, createdAt: -1 } },
    {
      $facet: {
        total: [{ $count: "count" }],
        items: [
          { $skip: skip },
          { $limit: limit },
          { $lookup: { from: Halaqa.collection.name, localField: "session.halaqa", foreignField: "_id", as: "halaqaDoc", pipeline: [{ $project: { name: 1 } }] } },
          { $lookup: { from: "users", localField: "session.teacher", foreignField: "_id", as: "teacherDoc", pipeline: [{ $project: { name: 1 } }] } },
        ],
      },
    },
  ];
  const [result] = await FollowUp.aggregate(pipeline);
  const items = result.items.map((item) => ({
    ...item,
    session: {
      _id: item.session._id,
      day: item.session.day,
      status: item.session.status,
      generalTopic: item.session.generalTopic || null,
      generalNotes: item.session.generalNotes || null,
      halaqa: item.halaqaDoc[0] || null,
      teacher: item.teacherDoc[0] || null,
    },
    halaqaDoc: undefined,
    teacherDoc: undefined,
  }));
  return { total: result.total[0]?.count || 0, items };
}

const staffRecord = (item) => ({
  _id: item._id,
  session: item.session,
  attendance: item.attendance,
  memorization: item.memorization || null,
  review: item.review || null,
  farReview: item.farReview || null,
  mistakeLog: item.mistakeLog || [],
  overallGrade: item.overallGrade || null,
  parentNote: item.parentNote || null,
  teacherNotes: item.teacherNotes || null,
  legacy: (item.newMemorization || item.revision || item.recitationRating || item.homework)
    ? { newMemorization: item.newMemorization, revision: item.revision, recitationRating: item.recitationRating, behaviorRating: item.behaviorRating, homework: item.homework }
    : null,
});

async function studentReport(student, period) {
  const todayDay = today();
  const [{ items }, homework] = await Promise.all([
    studentRecords(student._id, period),
    Homework.find({ student: student._id, dueDay: { $gte: period.from, $lte: period.to } }).sort({ dueDay: -1 }).lean(),
  ]);
  const summary = summarizeRecords(items);
  return {
    period,
    insufficient: items.length === 0,
    basedOnSessions: items.length,
    summary,
    homework: summarizeHomework(homework, todayDay),
    sessions: items.map(staffRecord),
  };
}

// GET /api/students/:id/education?from&to — الملف التعليمي للطالب (الإدارة/المعلم/المشرف)
exports.getStudentEducation = catchAsync(async (req, res) => {
  const student = await studentInScope(req.user, req.params.id);
  const period = parsePeriod(req.query);
  const [report, pendingHomework, recentHomework] = await Promise.all([
    studentReport(student, period),
    Homework.find({ student: student._id, status: "pending" }).sort({ dueDay: 1 }).limit(20).lean(),
    Homework.find({ student: student._id, status: { $ne: "pending" } }).sort({ checkedAt: -1 }).limit(10).lean(),
  ]);
  const canEditHomework = req.user.role === "admin"
    || (req.user.role === "teacher" && String(student.halaqa?.teacher?._id) === String(req.user._id));
  res.json({
    success: true,
    data: {
      student: {
        _id: student._id,
        fullName: student.fullName,
        age: student.age,
        gender: student.gender,
        level: student.level || null,
        memorizedJuz: student.memorizedJuz ?? null,
        active: student.active,
        halaqa: student.halaqa ? { _id: student.halaqa._id, name: student.halaqa.name } : null,
        teacher: student.halaqa?.teacher ? { _id: student.halaqa.teacher._id, name: student.halaqa.teacher.name } : null,
      },
      report,
      pendingHomework,
      recentHomework,
      canEditProgress: ["admin", "teacher"].includes(req.user.role),
      canEditHomework,
    },
  });
});

// GET /api/analytics/students/:id?from&to — تقرير الطالب
exports.studentAnalytics = catchAsync(async (req, res) => {
  const student = await studentInScope(req.user, req.params.id);
  const period = parsePeriod(req.query);
  res.json({ success: true, data: { student: { _id: student._id, fullName: student.fullName, halaqa: student.halaqa?.name || null }, ...(await studentReport(student, period)) } });
});

// GET /api/analytics/halaqas/:id?from&to — تقرير الحلقة والجلسات
exports.halaqaAnalytics = catchAsync(async (req, res) => {
  const halaqa = await canAccessHalaqa(req.user, assertObjectId(req.params.id));
  if (!halaqa) throw new AppError("الحلقة غير موجودة أو ليست ضمن صلاحياتك", 404);
  await halaqa.populate("teacher", "name");
  const period = parsePeriod(req.query);
  const todayDay = today();

  const sessions = await sessionsInPeriod({ halaqa: halaqa._id }, period.from, period.to);
  const sessionIds = sessions.map((item) => item._id);
  const [records, homework, currentStudents] = await Promise.all([
    FollowUp.find({ report: { $in: sessionIds } }).lean(),
    Homework.find({ halaqa: halaqa._id, dueDay: { $gte: period.from, $lte: period.to } }).lean(),
    enrolledStudentIds([halaqa._id]).then((enrolled) => Student.find({ $or: [{ halaqa: halaqa._id }, { _id: { $in: enrolled } }], active: true })
      .select("fullName level").sort("fullName").lean()),
  ]);

  // الطلاب: الحاليون + من لهم سجلات في الفترة (حتى لو انتقلوا)
  const recordStudentIds = [...new Set(records.map((item) => String(item.student)))]
    .filter((id) => !currentStudents.some((s) => String(s._id) === id));
  const formerStudents = recordStudentIds.length
    ? await Student.find({ _id: { $in: recordStudentIds } }).select("fullName level").lean()
    : [];
  const sessionDayById = new Map(sessions.map((item) => [String(item._id), item.day]));

  const studentRows = [...currentStudents.map((s) => ({ ...s, current: true })), ...formerStudents.map((s) => ({ ...s, current: false }))]
    .map((student) => {
      const mine = records.filter((item) => String(item.student) === String(student._id));
      const lastDay = mine.map((item) => sessionDayById.get(String(item.report))).sort().pop() || null;
      return {
        student: { _id: student._id, fullName: student.fullName, level: student.level || null, current: student.current },
        summary: summarizeRecords(mine),
        homework: summarizeHomework(homework.filter((item) => String(item.student) === String(student._id)), todayDay),
        lastSessionDay: lastDay,
      };
    });

  const countsFor = await sessionCounts(sessionIds);
  const missing = missingDays(halaqa, new Set(sessions.map((item) => item.day)), period.from, period.to);
  res.json({
    success: true,
    data: {
      halaqa: { _id: halaqa._id, name: halaqa.name, teacher: halaqa.teacher?.name || null, days: effectiveDays(halaqa) },
      period,
      insufficient: sessions.length === 0,
      sessionsCount: { total: sessions.length, completed: sessions.filter((s) => s.status === "completed").length, open: sessions.filter((s) => s.status === "open").length },
      missingSessions: missing,
      summary: summarizeRecords(records),
      homework: summarizeHomework(homework, todayDay),
      students: studentRows,
      sessions: sessions.map((session) => ({
        _id: session._id, day: session.day, status: session.status, generalTopic: session.generalTopic || null, counts: countsFor(session._id),
      })),
    },
  });
});

module.exports.studentRecords = studentRecords;
module.exports.sessionsInPeriod = sessionsInPeriod;
module.exports.missingDays = missingDays;
module.exports.frequentAbsentees = frequentAbsentees;
module.exports.FREQUENT_ABSENCE_MIN = FREQUENT_ABSENCE_MIN;
module.exports.staffRecord = staffRecord;
module.exports.studentInScope = studentInScope;
