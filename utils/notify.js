// إنشاء الإشعارات داخل المنصة.
// - تُستدعى فقط بعد نجاح العملية الأصلية.
// - لا تُرسل لحسابات غير نشطة.
// - key يمنع تكرار إشعار لنفس الحدث لنفس المستخدم (upsert + $setOnInsert).
// - لا تحتوي أبدًا ملاحظات داخلية. فشلها لا يُفشل العملية الأصلية.
const Notification = require("../models/notificationModel");
const User = require("../models/userModel");
const Student = require("../models/studentModel");
const FollowUp = require("../models/studentFollowUpModel");
const Homework = require("../models/homeworkModel");
const { formatPortion } = require("./quran");

const clip = (text, max) => (text && text.length > max ? `${text.slice(0, max - 1)}…` : text);

async function notify(entries, { throwOnError = false } = {}) {
  try {
    const list = entries.filter((entry) => entry?.user && entry.key && entry.title);
    if (!list.length) return 0;
    const ids = [...new Set(list.map((entry) => String(entry.user)))];
    const active = new Set((await User.find({ _id: { $in: ids }, active: true }).select("_id").lean()).map((user) => String(user._id)));
    const activeList = list.filter((entry) => active.has(String(entry.user)));
    const ops = activeList.map((entry) => ({
      updateOne: {
        filter: { user: entry.user, key: entry.key },
        update: {
          $setOnInsert: {
            user: entry.user,
            key: entry.key,
            type: entry.type,
            title: clip(entry.title, 140),
            body: clip(entry.body || "", 400) || undefined,
            link: entry.link && entry.link.startsWith("/dashboard") ? entry.link : undefined,
            readAt: null,
            createdAt: new Date(),
          },
        },
        upsert: true,
      },
    }));
    if (!ops.length) return 0;
    const result = await Notification.bulkWrite(ops, { ordered: false });
    // إشعار الجهاز (Web Push) للإشعارات الجديدة فعلًا فقط — في الخلفية ولا يؤخر العملية
    // نمرر الإدخال الأصلي (مع بيانات push المنظمة) — لا تُحفظ في الإشعار نفسه
    const fresh = Object.keys(result.upsertedIds || {}).map((index) => activeList[Number(index)]);
    const pushable = fresh.filter((entry) => !entry.push?.suppressed);
    if (pushable.length) require("./webPush").sendForEntries(pushable).catch(() => {});
    return result.upsertedCount || 0;
  } catch (error) {
    console.error("[notify] failed:", error.message);
    if (throwOnError) throw error;
    return 0;
  }
}

const ATTENDANCE_TEXT = { present: "حضر الجلسة", late: "حضر متأخرًا", excused: "غياب بعذر", absent: "غاب عن الجلسة" };
const HOMEWORK_TYPE_TEXT = { memorization: "حفظ جديد", review: "مراجعة صغرى", far_review: "مراجعة كبرى", other: "واجب" };

function followUpText(record) {
  const parts = [ATTENDANCE_TEXT[record.attendance]];
  const memorization = formatPortion(record.memorization);
  const review = formatPortion(record.review);
  if (memorization) parts.push(`حفظ: ${memorization}`);
  if (review) parts.push(`مراجعة: ${review}`);
  const farReview = formatPortion(record.farReview);
  if (farReview) parts.push(`مراجعة بعيدة: ${farReview}`);
  return parts.filter(Boolean).join(" · ");
}

const homeworkText = (items) => items.map((item) => {
  const what = formatPortion(item.portion) || item.description || "";
  return `${HOMEWORK_TYPE_TEXT[item.type] || "واجب"}${what ? `: ${what}` : ""}`;
}).join(" · ");

// بعد إنهاء الجلسة: متابعة جديدة / غياب / واجب جديد لولي الأمر وحساب الطالب (إن وجد)
async function notifySessionCompleted(session) {
  try {
    const sessionId = String(session._id);
    const day = session.day;
    const [records, homework] = await Promise.all([
      FollowUp.find({ report: session._id }).select("student attendance memorization review farReview").lean(),
      Homework.find({ session: session._id }).select("student type portion description dueDay").lean(),
    ]);
    const studentIds = [...new Set([...records, ...homework].map((item) => String(item.student)))];
    if (!studentIds.length) return;
    const students = await Student.find({ _id: { $in: studentIds }, active: true }).select("fullName parent userAccount").lean();
    const entries = [];
    students.forEach((student) => {
      const id = String(student._id);
      const name = student.fullName.split(" ")[0];
      const record = records.find((item) => String(item.student) === id);
      const tasks = homework.filter((item) => String(item.student) === id);
      const childLink = (tab) => `/dashboard/children/${id}?tab=${tab}`;
      if (record) {
        const absent = record.attendance === "absent";
        entries.push({
          user: student.parent,
          type: absent ? "absence" : "followup",
          key: `${absent ? "absence" : "followup"}:${sessionId}:${id}`,
          title: absent ? `غياب ${name} في جلسة ${day}` : `متابعة جديدة لـ${name}`,
          body: absent ? "سجّل المعلم غيابًا بدون عذر في هذه الجلسة." : followUpText(record),
          link: childLink(absent ? "attendance" : "records"),
        });
        if (student.userAccount && !absent) {
          entries.push({
            user: student.userAccount, type: "followup", key: `followup:${sessionId}:${id}`,
            title: "تمت إضافة متابعة جديدة لك", body: followUpText(record), link: "/dashboard/progress",
          });
        }
      }
      if (tasks.length) {
        const due = tasks[0].dueDay;
        entries.push({
          user: student.parent, type: "homework", key: `homework:${sessionId}:${id}`,
          title: `واجب جديد لـ${name}`, body: `${homeworkText(tasks)} — موعد التسليم ${due}`, link: childLink("homework"),
        });
        if (student.userAccount) {
          entries.push({
            user: student.userAccount, type: "homework", key: `homework:${sessionId}:${id}`,
            title: "عندك واجب جديد", body: `${homeworkText(tasks)} — موعد التسليم ${due}`, link: "/dashboard/homework",
          });
        }
      }
    });
    await notify(entries);
  } catch (error) {
    console.error("[notify] session completed:", error.message);
  }
}

module.exports = { notify, notifySessionCompleted, homeworkText, clip };
