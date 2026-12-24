// فرسان/نجمات الشهر: ترشيح تلقائي من متوسط تقييم اليوم (50 درجة) لكل حلقة → تكريمات «مسودة» تنتظر اعتماد
// شؤون الطلاب (نفس مسار التكريم الموجود). عند نشر التكريم تُنشر بطاقة «فرسان/نجمات الشهر» في غرفة الحلقة.
const Halaqa = require("../models/halaqaModel");
const Student = require("../models/studentModel");
const User = require("../models/userModel");
const Award = require("../models/awardModel");
const Setting = require("../models/settingModel");
const monthStats = require("./monthStats");
const { notify } = require("./notify");

const DEFAULT_COUNT = 3;
const MIN_SESSIONS = 3;
const MARKER_KEY = "monthly_knights_last";

const monthRange = (month) => {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
};
const previousMonth = (day) => {
  const [y, m] = day.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
const MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const monthLabel = (from) => `${MONTHS[Number(from.slice(5, 7)) - 1]} ${from.slice(0, 4)}`;

// الترتيب (دالة نقية): متوسط اليوم ثم الحضور ثم مرات «فارس اليوم» ثم الفجر. التعادل على الحد يدخل الكل.
// rows = [{ student, attended, daily: { average }, knights, fajr: { approvedDays } }]
function rank(rows, { count = DEFAULT_COUNT, minSessions = MIN_SESSIONS } = {}) {
  const eligible = rows.filter((row) => row.attended >= minSessions && Number.isFinite(row.daily?.average));
  const key = (row) => [row.daily.average, row.attended, row.knights || 0, row.fajr?.approvedDays || 0];
  const cmp = (a, b) => {
    const ka = key(a); const kb = key(b);
    for (let i = 0; i < ka.length; i += 1) if (ka[i] !== kb[i]) return kb[i] - ka[i];
    return 0;
  };
  const sorted = [...eligible].sort(cmp);
  if (sorted.length <= count) return sorted;
  const edge = sorted[count - 1];
  return sorted.filter((row, index) => index < count || cmp(row, edge) === 0);
}

// ترشيح شهر لحلقات (الافتراضي: كل الحلقات التقليدية النشطة). يرجع ما أُنشئ وما تخطّاه.
async function generate({ month, halaqaIds, count = DEFAULT_COUNT, actor }) {
  const { from, to } = monthRange(month);
  const { systemAward } = require("../controllers/awardController").helpers;
  const halaqas = await Halaqa.find({ active: true, program: null, ...(halaqaIds?.length ? { _id: { $in: halaqaIds } } : {}) }).select("name").lean();
  const stats = await monthStats.statsFor(halaqas.map((h) => h._id), from, to);
  const created = [];
  let skipped = 0;
  for (const halaqa of halaqas) {
    const group = stats.get(String(halaqa._id));
    const rows = [...(group?.students || new Map()).entries()].map(([student, summary]) => ({ student, ...summary }));
    const winners = rank(rows, { count });
    if (!winners.length) continue;
    const students = await Student.find({ _id: { $in: winners.map((w) => w.student) }, active: true }).select("fullName gender").lean();
    const byId = new Map(students.map((s) => [String(s._id), s]));
    for (const winner of winners) {
      const student = byId.get(winner.student);
      if (!student) continue;
      const girl = student.gender === "female";
      const result = await systemAward({
        type: "month_knight", title: girl ? "نجمة الشهر" : "فارس الشهر", halaqa: halaqa._id, from, to, studentId: student._id,
        snapshot: { daily: winner.daily, attended: winner.attended, knights: winner.knights, fajr: winner.fajr, late: winner.late },
        reason: `متوسط تقييم اليوم ${winner.daily.average} من ${winner.daily.max} في ${winner.attended} حلقة (${monthLabel(from)})`,
        actor, uniqueKey: `month_knight:auto:${halaqa._id}:${from}:${student._id}`,
      });
      if (result.award) created.push({ halaqa: halaqa.name, student: student.fullName, average: winner.daily.average });
      else skipped += 1;
    }
  }
  if (created.length) {
    const reviewers = await User.find({ active: true, $or: [{ role: "admin" }, { permissions: "student_affairs" }] }).select("_id").lean();
    await notify(reviewers.map((u) => ({
      user: u._id, type: "award", key: `month_knights_ready:${from}`,
      title: `ترشيحات فرسان ونجمات ${monthLabel(from)} جاهزة`, body: `${created.length} ترشيح من متوسط تقييم اليوم. راجعها واعتمدها ثم انشرها.`,
      link: "/dashboard/awards",
    })));
  }
  return { month, from, to, created, skipped };
}

// المهمة الشهرية: يوم 1 من الشهر بعد 9 الصبح بتوقيت المركز تُرشَّح فرسان الشهر الماضي (مرة واحدة)
async function runMonthly({ now = new Date() } = {}) {
  const { localParts } = require("./initiatives");
  const { day, minutes } = localParts(now, "Africa/Cairo");
  if (!day.endsWith("-01") || minutes < 9 * 60) return null;
  const month = previousMonth(day);
  const marker = await Setting.findOne({ key: MARKER_KEY }).lean();
  if (marker?.value === month) return null;
  const actor = await User.findOne({ role: "admin", active: true }).select("_id name").lean();
  if (!actor) return null;
  const result = await generate({ month, actor });
  await Setting.updateOne({ key: MARKER_KEY }, { value: month }, { upsert: true });
  return { month, created: result.created.length };
}

// بطاقة «فرسان/نجمات الشهر» في غرفة الحلقة من التكريمات المنشورة (تتحدث مع كل نشر)
async function postRoomCard(halaqaId, from, to) {
  try {
    if (!halaqaId) return;
    const awards = await Award.find({ type: "month_knight", halaqa: halaqaId, "period.from": from, "period.to": to, status: "published" })
      .populate({ path: "student", select: "fullName gender photoVersion active" }).sort("publishedAt").lean();
    const list = awards.filter((a) => a.student?.active);
    if (!list.length) return;
    const halaqa = await Halaqa.findById(halaqaId).select("name").lean();
    const girls = list.filter((a) => a.student.gender === "female").length > list.length / 2;
    const sender = await User.findById(list.at(-1).publishedBy).select("name role").lean()
      || await User.findOne({ role: "admin", active: true }).select("name role").lean();
    if (!sender || !halaqa) return;
    const { postToHalaqaRoom } = require("../controllers/chatController");
    await postToHalaqaRoom({
      halaqaId, sender, kind: "month_knights",
      text: `🏆 ${girls ? "نجمات" : "فرسان"} شهر ${monthLabel(from)} — حلقة ${halaqa.name}`,
      payload: {
        halaqa: halaqa.name, month: monthLabel(from), girls,
        students: list.map((a) => ({ id: String(a.student._id), name: a.student.fullName, photoVersion: a.student.photoVersion || null, average: a.scoreSnapshot?.daily?.average ?? null })),
      },
      key: `month-knights-${halaqaId}-${from}`,
    });
  } catch (error) {
    console.error("[month-knights] room card failed:", error.message);
  }
}

module.exports = { rank, generate, runMonthly, postRoomCard, monthRange, previousMonth, monthLabel, DEFAULT_COUNT, MIN_SESSIONS };
