const Student = require("../models/studentModel");
const FollowUp = require("../models/studentFollowUpModel");
const Subscription = require("../models/subscriptionModel");
const Payment = require("../models/paymentModel");
const Homework = require("../models/homeworkModel");
const catchAsync = require("../utils/catchAsync");
const { summarizeAttendance, summarizeProgress } = require("../utils/progress");
const { summarizeSubscription } = require("../utils/subscriptionStatus");
const { toParentFollowUp, toParentSubscription, toParentHomework } = require("../utils/parentView");
const { summarizeRecords, sessionDay } = require("../utils/education");
const { today } = require("../utils/dates");

// ولي الأمر يرى فقط الجلسات التي أنهاها المعلم (الجارية لا تظهر). الجلسات القديمة بدون status تُعامل كمكتملة.
const isPublished = (session) => session && session.status !== "open";

const NOT_RECORDED = "—";

// آخر متابعة للابن بالحقول المسجلة فعلًا فقط (بدون ملاحظات).
// legacy*: حقول توافق مؤقتة للواجهة القديمة (قبل Phase 00) حتى لا تتعطل لو كانت مفتوحة في متصفح.
// قيمها آمنة: لا ملاحظات ولا تقييمات مختلقة ("—" = غير مسجل). تُحذف بعد استقرار الواجهة الجديدة.
function formatReport(followUp) {
  if (!followUp?.report) return null;
  const report = toParentFollowUp(followUp);
  return {
    ...report,
    // @deprecated legacy frontend fields
    period: report.topic || "تقرير الحلقة",
    levels: {
      memorization: report.recitationRating || NOT_RECORDED,
      review: NOT_RECORDED,
      tajweed: NOT_RECORDED,
      fluency: NOT_RECORDED,
      commitment: report.behaviorRating || NOT_RECORDED,
    },
    strengths: [],
    improvements: [],
    teacherNote: "لا توجد ملاحظات",
    recommendations: report.homework ? [report.homework] : [],
  };
}

const byStudent = (items) => items.reduce((map, item) => {
  const key = String(item.student);
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(item);
  return map;
}, new Map());

exports.getDashboard = catchAsync(async (req, res) => {
  const students = await Student.find({ parent: req.user._id, active: true })
    .populate({
      path: "halaqa",
      select: "name teacher schedule location",
      populate: { path: "teacher", select: "name" },
    })
    .sort("fullName");

  const studentIds = students.map((student) => student._id);
  const [followUps, subscriptions, payments, homework] = await Promise.all([
    FollowUp.find({ student: { $in: studentIds } }).populate({
      path: "report",
      select: "date day status generalTopic teacher",
      populate: { path: "teacher", select: "name" },
    }),
    Subscription.find({ student: { $in: studentIds } }),
    Payment.find({ student: { $in: studentIds } }).sort("-date"),
    // الواجبات المعلقة + آخر الواجبات المتابَعة (محدودة)
    Homework.find({ student: { $in: studentIds } }).sort({ dueDay: -1 }).limit(60 * Math.max(studentIds.length, 1))
      .populate("session", "status").lean(),
  ]);

  const followUpsByStudent = byStudent(followUps.filter((item) => isPublished(item.report)));
  const homeworkByStudent = byStudent(homework.filter((item) => isPublished(item.session)));
  const monthStart = `${today().slice(0, 8)}01`;
  const paymentsByStudent = byStudent(payments);
  const subscriptionByStudent = new Map(subscriptions.map((item) => [String(item.student), item]));

  const now = new Date();
  const children = students.map((student) => {
    const key = String(student._id);
    const records = (followUpsByStudent.get(key) || [])
      .sort((a, b) => new Date(b.report.date) - new Date(a.report.date));
    const childHomework = homeworkByStudent.get(key) || [];
    const month = summarizeRecords(records.filter((item) => sessionDay(item.report) >= monthStart));

    return {
      id: student._id,
      name: student.fullName,
      age: student.age,
      gender: student.gender,
      circle: student.halaqa?.name || "غير محدد",
      teacher: student.halaqa?.teacher?.name || "غير محدد",
      level: student.level || "غير محدد",
      activity: student.active ? "active" : "inactive",
      overview: {
        progress: summarizeProgress(student, records, now),
        attendance: summarizeAttendance(records),
        lastReport: formatReport(records[0]),
        homework: {
          pending: childHomework.filter((item) => item.status === "pending").sort((a, b) => (a.dueDay < b.dueDay ? -1 : 1)).map(toParentHomework),
          recent: childHomework.filter((item) => item.status !== "pending").slice(0, 5).map(toParentHomework),
        },
        // ملخص هذا الشهر من الجلسات المكتملة فقط
        month: { from: monthStart, sessions: month.recordedSessions, attendance: month.attendance, memorization: month.memorization, review: month.review },
        // @deprecated توافق مع الواجهة القديمة: لا يوجد مصدر بيانات لهذه الأقسام بعد
        lastAchievement: null,
        upcoming: [],
        announcements: [],
        payments: toParentSubscription(
          summarizeSubscription(subscriptionByStudent.get(key), paymentsByStudent.get(key), now),
        ),
      },
    };
  });

  res.json({
    success: true,
    data: {
      parent: {
        id: req.user._id,
        name: req.user.name,
        phone: req.user.phone,
      },
      children,
      // @deprecated توافق مع الواجهة القديمة
      notifications: [],
    },
  });
});
