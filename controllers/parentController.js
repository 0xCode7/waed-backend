const Student = require("../models/studentModel");
const FollowUp = require("../models/studentFollowUpModel");
const Subscription = require("../models/subscriptionModel");
const Payment = require("../models/paymentModel");
const catchAsync = require("../utils/catchAsync");
const { summarizeAttendance, summarizeProgress } = require("../utils/progress");
const { summarizeSubscription } = require("../utils/subscriptionStatus");

function formatReport(followUp) {
  if (!followUp?.report) return null;
  const report = followUp.report;
  return {
    id: followUp._id,
    date: report.date,
    teacher: report.teacher?.name || "—",
    period: report.generalTopic || "تقرير الحلقة",
    levels: {
      memorization: followUp.recitationRating || "—",
      review: followUp.revision ? "مسجل" : "—",
      tajweed: "—",
      fluency: followUp.recitationRating || "—",
      commitment: followUp.behaviorRating || "—",
    },
    strengths: [],
    improvements: [],
    teacherNote: followUp.teacherNotes || report.generalNotes || "لا توجد ملاحظات",
    recommendations: followUp.homework ? [followUp.homework] : [],
    newMemorization: followUp.newMemorization || null,
    revision: followUp.revision || null,
    attendance: followUp.attendance,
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
  const [followUps, subscriptions, payments] = await Promise.all([
    FollowUp.find({ student: { $in: studentIds } }).populate({
      path: "report",
      select: "date generalTopic generalNotes teacher",
      populate: { path: "teacher", select: "name" },
    }),
    Subscription.find({ student: { $in: studentIds } }),
    Payment.find({ student: { $in: studentIds } }).sort("-date"),
  ]);

  const followUpsByStudent = byStudent(followUps.filter((item) => item.report));
  const paymentsByStudent = byStudent(payments);
  const subscriptionByStudent = new Map(subscriptions.map((item) => [String(item.student), item]));

  const now = new Date();
  const children = students.map((student) => {
    const key = String(student._id);
    const records = (followUpsByStudent.get(key) || [])
      .sort((a, b) => new Date(b.report.date) - new Date(a.report.date));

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
        lastAchievement: null,
        lastReport: formatReport(records[0]),
        upcoming: [],
        announcements: [],
        payments: summarizeSubscription(subscriptionByStudent.get(key), paymentsByStudent.get(key), now),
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
      notifications: [],
    },
  });
});
