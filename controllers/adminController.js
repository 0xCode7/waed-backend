const Student = require("../models/studentModel");
const Halaqa = require("../models/halaqaModel");
const User = require("../models/userModel");
const HalaqaReport = require("../models/halaqaReportModel");
const FollowUp = require("../models/studentFollowUpModel");
const Subscription = require("../models/subscriptionModel");
const catchAsync = require("../utils/catchAsync");
const { summarizeAttendance } = require("../utils/progress");
const { computeStatus, computeDueAmount } = require("../utils/subscriptionStatus");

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
  subscriptions
    .filter((item) => activeSet.has(String(item.student)))
    .forEach((item) => {
      subscriptionCounts[computeStatus(item, now)] += 1;
      totalDue += computeDueAmount(item, now);
    });
  const withoutSubscription = activeSet.size - subscriptions.filter((item) => activeSet.has(String(item.student))).length;

  const staleHalaqas = halaqaRows.filter((item) => item.needsFollowUp);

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
      generatedAt: now,
    },
  });
});
