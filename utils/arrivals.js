// وصول الطلاب: الحالة (حاضر/متأخر) من وقت الوصول، وإشعار ولي الأمر في نفس اللحظة.
// الغائب والمعذور بيتبلّغوا عند إنهاء الجلسة (utils/notify.js).
const FollowUp = require("../models/studentFollowUpModel");
const Student = require("../models/studentModel");
const Notification = require("../models/notificationModel");
const { notify } = require("./notify");
const { ATTENDED } = require("./education");
const daily = require("./dailyEvaluation");
const { clockLabel } = require("./firstAttendeesPost");

const keyFor = (sessionId, studentId) => `arrival:${sessionId}:${studentId}`;

async function applyLateness(session, halaqa, studentIds) {
  const records = await FollowUp.find({
    report: session._id, student: { $in: studentIds }, attendance: { $in: ATTENDED }, arrivedAt: { $exists: true },
  }).select("attendance arrivedAt").lean();
  const ops = records.flatMap((record) => {
    const attendance = daily.attendanceFor(record.arrivedAt, halaqa.startTime);
    return attendance && attendance !== record.attendance
      ? [{ updateOne: { filter: { _id: record._id }, update: { $set: { attendance } } } }] : [];
  });
  if (ops.length) await FollowUp.bulkWrite(ops);
}

// المفتاح ثابت لكل طالب في الجلسة، فالإشعار بيتبعت مرة واحدة بس
async function notifyArrivals(session, studentIds) {
  const records = await FollowUp.find({
    report: session._id, student: { $in: studentIds }, attendance: { $in: ATTENDED }, arrivedAt: { $exists: true },
  }).select("student attendance arrivedAt").lean();
  if (!records.length) return;
  const students = await Student.find({ _id: { $in: records.map((r) => r.student) }, active: true }).select("fullName gender parent").lean();
  const byId = new Map(students.map((s) => [String(s._id), s]));
  await notify(records.flatMap((record) => {
    const student = byId.get(String(record.student));
    if (!student?.parent) return [];
    const name = student.fullName.split(" ")[0];
    const girl = student.gender === "female";
    const late = record.attendance === "late";
    return [{
      user: student.parent,
      type: "followup",
      key: keyFor(session._id, student._id),
      title: `${name} ${girl ? "حضرت" : "حضر"} الحلقة اليوم${late ? (girl ? " متأخرة" : " متأخرًا") : ""}`,
      body: `${girl ? "وصلت" : "وصل"} الساعة ${clockLabel(record.arrivedAt)}`,
      link: `/dashboard/children/${student._id}?tab=attendance`,
    }];
  }));
}

async function notifiedStudents(sessionId, studentIds) {
  const rows = await Notification.find({ key: { $in: studentIds.map((id) => keyFor(sessionId, id)) } }).select("key").lean();
  return new Set(rows.map((row) => row.key.split(":")[2]));
}

module.exports = { keyFor, applyLateness, notifyArrivals, notifiedStudents };
