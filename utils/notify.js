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
const absence = require("./absenceAlerts");
const Halaqa = require("../models/halaqaModel");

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
    if (pushable.length) {
      require("./webPush").sendForEntries(pushable).catch(() => {});
      require("./fcm").wake(pushable);
    }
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
    const students = await Student.find({ _id: { $in: studentIds }, active: true }).select("fullName gender parent userAccount").lean();
    const entries = [];
    // الغياب: رسالة متدرجة حسب التكرار + ملخص للإدارة
    const absentIds = records.filter((r) => r.attendance === "absent").map((r) => String(r.student));
    const history = absentIds.length ? await absence.historyFor(absentIds, day) : new Map();
    const absentRows = [];
    students.forEach((student) => {
      const id = String(student._id);
      const name = student.fullName.split(" ")[0];
      const record = records.find((item) => String(item.student) === id);
      const tasks = homework.filter((item) => String(item.student) === id);
      const childLink = (tab) => `/dashboard/children/${id}?tab=${tab}`;
      if (record) {
        const absent = record.attendance === "absent";
        let message = { title: `متابعة جديدة لـ${name}`, body: followUpText(record) };
        if (absent) {
          const level = absence.absenceLevel(history.get(id) || [{ day, attendance: "absent" }], day);
          absentRows.push({ name: student.fullName.split(" ").slice(0, 2).join(" "), ...level });
          message = absence.parentMessage(level, { name, girl: student.gender === "female", day });
        }
        entries.push({
          user: student.parent,
          type: absent ? "absence" : "followup",
          key: `${absent ? "absence" : "followup"}:${sessionId}:${id}`,
          title: message.title,
          body: message.body,
          link: childLink(absent ? "attendance" : "records"),
        });
        if (student.userAccount && !absent) {
          entries.push({
            user: student.userAccount, type: "followup", key: `followup:${sessionId}:${id}`,
            title: "تمت إضافة متابعة جديدة لك", body: followUpText(record), link: "/dashboard/progress",
          });
        }
      }
      const required = tasks.filter((item) => item.type !== "other");
      const other = tasks.filter((item) => item.type === "other");
      const groups = [
        { list: required, key: "homework", title: `المطلوب للحلقة القادمة من ${name}`, own: "المطلوب منك للحلقة القادمة" },
        { list: other, key: "homework_other", title: `واجب جديد لـ${name}`, own: "عندك واجب جديد" },
      ];
      for (const group of groups.filter((g) => g.list.length)) {
        const due = group.list[0].dueDay;
        entries.push({
          user: student.parent, type: "homework", key: `${group.key}:${sessionId}:${id}`,
          title: group.title, body: `${homeworkText(group.list)} — موعد التسميع ${due}`, link: childLink("homework"),
        });
        if (student.userAccount) {
          entries.push({
            user: student.userAccount, type: "homework", key: `${group.key}:${sessionId}:${id}`,
            title: group.own, body: `${homeworkText(group.list)} — موعد التسميع ${due}`, link: "/dashboard/homework",
          });
        }
      }
    });
    if (absentRows.length) {
      const halaqa = await Halaqa.findById(session.halaqa).select("name supervisor").lean();
      const admins = await User.find({ role: "admin", active: true }).select("_id").lean();
      const staff = [...new Set([...admins.map((u) => String(u._id)), halaqa?.supervisor && String(halaqa.supervisor)].filter(Boolean))];
      const summary = absence.adminSummary(absentRows, { halaqa: halaqa?.name || "", day });
      staff.forEach((user) => entries.push({
        user, type: "absence", key: `absence_summary:${sessionId}`, title: summary.title, body: summary.body, link: `/dashboard/sessions/${sessionId}`,
      }));
    }
    await notify(entries);
  } catch (error) {
    console.error("[notify] session completed:", error.message);
  }
}

module.exports = { notify, notifySessionCompleted, homeworkText, clip };
