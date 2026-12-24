// تصدير تقرير الطالب (PDF/Excel/طباعة تُبنى في الواجهة من هذه البيانات).
// الصلاحية: الإدارة الكل، المعلم/المشرف ضمن نطاقهم، ولي الأمر أبناؤه فقط، الطالب نفسه فقط.
// المحتوى آمن للمشاركة مع ولي الأمر دائمًا: نفس allowlist ولي الأمر (بدون ملاحظات المعلم الداخلية أو بيانات إدارية).
const Student = require("../models/studentModel");
const User = require("../models/userModel");
const Homework = require("../models/homeworkModel");
const HalaqaReport = require("../models/halaqaReportModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { assertObjectId } = require("../utils/validation");
const { toParentFollowUp, toParentHomework } = require("../utils/parentView");
const { summarizeRecords, GRADE_LABELS, ATTENDANCE_LABELS } = require("../utils/education");
const { formatPortion } = require("../utils/quran");
const { today, addDays, parsePeriod, assertDay } = require("../utils/dates");
const { portionPages } = require("../utils/quranPages");
const { surahName } = require("../utils/quran");

const MISTAKE_KIND_LABELS = { hifz: "حفظ", tajweed: "تجويد" };
const { studentRecords, studentInScope } = require("./educationController");

const HOMEWORK_TYPE_LABELS = { memorization: "حفظ جديد", review: "مراجعة صغرى", far_review: "مراجعة كبرى", other: "واجب" };
const HOMEWORK_STATUS_LABELS = { pending: "لم يُتابع بعد", done: "أنجزه", partial: "أنجز جزءًا", not_done: "لم ينجزه" };

function periodOf(query) {
  const todayDay = today();
  // تقرير الجلسة اليومي: يوم واحد (الافتراضي اليوم)
  if (query.period === "day") {
    const day = query.day === undefined ? todayDay : assertDay(query.day, "اليوم غير صحيح");
    return { from: day, to: day, kind: "day" };
  }
  if (query.from || query.to) return { ...parsePeriod(query), kind: "custom" };
  if (query.period === "week") return { from: addDays(todayDay, -6), to: todayDay, kind: "week" };
  if (query.period === "3months") return { from: addDays(todayDay, -89), to: todayDay, kind: "3months" };
  return { from: `${todayDay.slice(0, 8)}01`, to: todayDay, kind: "month" };
}

async function studentFor(user, id) {
  // الطالب يطلب تقريره بـ me (صفحة "حفظي وتقدمي" لا تعرف معرّف ملفه)
  if (user.role === "student" && id === "me") {
    const self = await Student.findOne({ userAccount: user._id, active: true }).lean();
    if (!self) throw new AppError("التقرير غير متاح", 404);
    return self;
  }
  const studentId = assertObjectId(id, "الطالب غير موجود");
  if (user.role === "parent") {
    const student = await Student.findOne({ _id: studentId, parent: user._id, active: true }).lean();
    if (!student) throw new AppError("الابن غير موجود أو غير مرتبط بحسابك", 404);
    return student;
  }
  if (user.role === "student") {
    const student = await Student.findOne({ _id: studentId, userAccount: user._id, active: true }).lean();
    if (!student) throw new AppError("التقرير غير متاح", 404);
    return student;
  }
  if (["admin", "teacher", "supervisor"].includes(user.role)) return studentInScope(user, studentId);
  throw new AppError("ليس لديك صلاحية", 403);
}

// GET /api/exports/students/:id/report?period=month|week|3months&from=&to=
exports.studentReport = catchAsync(async (req, res) => {
  const base = await studentFor(req.user, req.params.id);
  const student = await Student.findById(base._id)
    .populate({ path: "halaqa", select: "name teacher supervisor", populate: [{ path: "teacher", select: "name" }, { path: "supervisor", select: "name" }] })
    .lean();
  const period = periodOf(req.query);
  const [{ items }, homework] = await Promise.all([
    studentRecords(student._id, { from: period.from, to: period.to, onlyCompleted: true, limit: 2000 }),
    Homework.find({ student: student._id, dueDay: { $gte: period.from, $lte: period.to } }).sort({ dueDay: 1 }).lean(),
  ]);
  const published = new Set((await HalaqaReport.find({ _id: { $in: homework.map((h) => h.session) }, status: { $ne: "open" } }).select("_id").lean()).map((s) => String(s._id)));
  const summary = summarizeRecords(items);
  const showParentNote = req.user.role !== "student";
  const sessions = items.slice().reverse().map((record) => {
    const view = toParentFollowUp(record) || {};
    const portion = (p) => {
      if (!p?.surah) return null;
      const pages = portionPages(p);
      return {
        text: formatPortion(p), grade: GRADE_LABELS[p.grade] || null, mistakes: Number.isInteger(p.mistakes) ? p.mistakes : null,
        pages: pages.from === pages.to ? `ص ${pages.from}` : `ص ${pages.from}–${pages.to}`,
      };
    };
    return {
      day: record.session.day,
      halaqa: record.halaqaDoc?.[0]?.name || null,
      attendance: ATTENDANCE_LABELS[view.attendance] || null,
      memorization: portion(view.memorization),
      review: portion(view.review),
      farReview: portion(view.farReview),
      mistakes: (view.mistakeLog || []).map((m) => ({ kind: MISTAKE_KIND_LABELS[m.kind], ayah: `${surahName(m.surah)} ${m.ayah}`, note: m.note || null })),
      overallGrade: GRADE_LABELS[view.overallGrade] || null,
      note: showParentNote ? view.parentNote || null : null,
    };
  });
  const homeworkRows = homework.filter((h) => published.has(String(h.session))).map((h) => {
    const view = toParentHomework(h);
    return {
      dueDay: view.dueDay,
      type: HOMEWORK_TYPE_LABELS[view.type] || "واجب",
      task: view.portion ? formatPortion(view.portion) : view.description || "—",
      status: HOMEWORK_STATUS_LABELS[view.status] || view.status,
      reportedDone: Boolean(view.selfDoneAt),
    };
  });
  // رقم ولي الأمر للمشاركة اليدوية: لمن يرى بيانات ولي الأمر أصلًا (الإدارة/المعلم/المشرف)، وليس للطالب
  let parentPhone = null;
  if (["admin", "teacher", "supervisor"].includes(req.user.role) && student.parent) {
    parentPhone = (await User.findById(student.parent).select("phone active").lean())?.phone || null;
  }
  res.json({
    success: true,
    data: {
      center: "مركز واعد",
      generatedAt: new Date(),
      generatedBy: req.user.name,
      period,
      student: {
        id: student._id, fullName: student.fullName, age: student.age, level: student.level || null, memorizedJuz: student.memorizedJuz ?? null,
        halaqa: student.halaqa?.name || null, teacher: student.halaqa?.teacher?.name || null, supervisor: student.halaqa?.supervisor?.name || null,
      },
      summary: {
        sessions: items.length,
        attendance: summary.attendance,
        memorization: { ayahs: summary.memorization.ayahs, sessions: summary.memorization.sessions, surahs: summary.memorization.surahs, pages: summary.memorization.pages },
        review: { ayahs: summary.review.ayahs, sessions: summary.review.sessions, pages: summary.review.pages },
        farReview: { ayahs: summary.farReview.ayahs, sessions: summary.farReview.sessions },
        // مؤشرات من البيانات المسجلة فعلًا فقط (null = لا توجد بيانات كافية)
        averageGrade: summary.averageGrade,
        averageGradeLabel: summary.averageGrade === null ? null : summary.averageGrade >= 3.5 ? "ممتاز" : summary.averageGrade >= 2.5 ? "جيد جدًا" : summary.averageGrade >= 1.5 ? "جيد" : "يحتاج متابعة",
        gradedRecitations: summary.gradedRecitations,
        loggedMistakes: summary.loggedMistakes,
        homework: { total: homeworkRows.length, done: homeworkRows.filter((h) => h.status === "أنجزه").length },
      },
      sessions,
      homework: homeworkRows,
      parentPhone,
    },
  });
});
