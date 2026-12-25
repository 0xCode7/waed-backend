// خطة الطالب: الهدف، وجدول المراجعة المحسوب من خريطة الحفظ، واختبارات الأجزاء.
// العرض: الطاقم في نطاقه وولي الأمر لأبنائه. التعديل: الإدارة والمعلم والمشرف في نطاقهم.
const Student = require("../models/studentModel");
const StudentPlan = require("../models/studentPlanModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const audit = require("../utils/audit");
const { assertObjectId } = require("../utils/validation");
const { today, isValidDay } = require("../utils/dates");
const { effectiveDays } = require("../utils/schedule");
const { buildMemorizationMap } = require("../utils/memorizationMap");
const { studentRecords } = require("./educationController");
const P = require("../utils/studentPlan");
const { _studentQueryFor: studentQueryFor } = require("./studentController");

async function loadStudent(req) {
  const student = await Student.findOne({ ...(await studentQueryFor(req.user)), _id: assertObjectId(req.params.id) })
    .select("fullName gender halaqa memorizedJuz").populate("halaqa", "name days schedule").lean();
  if (!student) throw new AppError("الطالب غير موجود أو ليس لديك صلاحية", 404);
  return student;
}

const testView = (t) => ({ id: String(t._id), juz: t.juz, day: t.day, grade: t.grade ?? null, result: t.result, notes: t.notes || "", examinerName: t.examinerName || null });
const planView = (plan) => ({
  sessionAyahs: plan?.sessionAyahs ?? null, goalJuz: plan?.goalJuz ?? null, targetDay: plan?.targetDay ?? null,
  reviewCycleDays: plan?.reviewCycleDays ?? 14, notes: plan?.notes || "",
  juzTests: (plan?.juzTests || []).slice().sort((a, b) => (a.day < b.day ? 1 : -1)).map(testView),
  updatedAt: plan?.updatedAt || null, exists: Boolean(plan),
});

// GET /api/students/:id/plan
exports.getPlan = catchAsync(async (req, res) => {
  const student = await loadStudent(req);
  const [plan, records] = await Promise.all([
    StudentPlan.findOne({ student: student._id }).lean(),
    studentRecords(student._id, { onlyCompleted: req.user.role === "parent", limit: 5000 }),
  ]);
  const map = buildMemorizationMap(records.items.map((item) => ({ day: item.session?.day, memorization: item.memorization, review: item.review, farReview: item.farReview })));
  const view = planView(plan);
  const day = today();
  const schedule = P.reviewSchedule(map.surahs, view.reviewCycleDays);
  const index = P.todayIndex(day, schedule.days.length);
  const passed = new Set(view.juzTests.filter((t) => t.result === "pass").map((t) => t.juz));
  res.json({
    success: true,
    data: {
      student: { id: String(student._id), fullName: student.fullName, gender: student.gender, halaqa: student.halaqa?.name || null },
      plan: view,
      progress: { memorizedAyahs: map.memorizedAyahs, totalAyahs: map.totalAyahs, completeJuzs: map.completeJuzs },
      review: {
        cycleDays: view.reviewCycleDays, perDay: schedule.perDay, length: schedule.days.length,
        todayIndex: index, today: schedule.days[index] || [], next: schedule.days[(index + 1) % (schedule.days.length || 1)] || [],
        stale: P.staleSurahs(map.surahs, view.reviewCycleDays, day),
      },
      projection: P.projection({ memorizedAyahs: map.memorizedAyahs, goalJuz: view.goalJuz, sessionAyahs: view.sessionAyahs, weekDays: student.halaqa ? effectiveDays(student.halaqa) : [], today: day, targetDay: view.targetDay }),
      // أجزاء كاملة في خريطة الحفظ ولسه مااتختبرتش (أو محتاجة إعادة)
      testDue: map.juzs.filter((j) => j.total && j.memorized === j.total && !passed.has(j.juz)).map((j) => j.juz),
    },
  });
});

const num = (v, min, max, label) => {
  if (v === null || v === "" || v === undefined) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new AppError(`${label} لازم يكون رقم من ${min} لـ ${max}`, 400);
  return n;
};

// PUT /api/students/:id/plan { sessionAyahs, goalJuz, targetDay, reviewCycleDays, notes }
exports.updatePlan = catchAsync(async (req, res) => {
  const student = await loadStudent(req);
  const body = req.body || {};
  const update = {
    sessionAyahs: num(body.sessionAyahs, 1, 200, "حفظ الجلسة"),
    goalJuz: num(body.goalJuz, 1, 30, "الهدف"),
    reviewCycleDays: num(body.reviewCycleDays, 3, 60, "دورة المراجعة") ?? 14,
    targetDay: body.targetDay ? String(body.targetDay) : null,
    notes: String(body.notes || "").trim().slice(0, 500),
    updatedBy: req.user._id,
  };
  if (update.targetDay && (!isValidDay(update.targetDay) || update.targetDay <= today())) throw new AppError("التاريخ المستهدف لازم يكون بعد النهارده", 400);
  await StudentPlan.updateOne({ student: student._id }, { $set: update }, { upsert: true, runValidators: true });
  await audit.record(req.user, { action: "student.plan", entity: { type: "student", id: student._id, label: student.fullName }, summary: `تحديث خطة ${student.fullName}` });
  req.method = "GET";
  return exports.getPlan(req, res);
});

// POST /api/students/:id/plan/tests { juz, day, grade, result, notes }
exports.addJuzTest = catchAsync(async (req, res) => {
  const student = await loadStudent(req);
  const body = req.body || {};
  const juz = num(body.juz, 1, 30, "الجزء");
  if (!juz) throw new AppError("اختار الجزء", 400);
  const day = body.day ? String(body.day) : today();
  if (!isValidDay(day) || day > today()) throw new AppError("تاريخ الاختبار غير صحيح", 400);
  const grade = num(body.grade, 0, 100, "الدرجة");
  const result = ["pass", "retake"].includes(body.result) ? body.result : (grade !== null && grade >= 60 ? "pass" : "retake");
  const test = { juz, day, grade, result, notes: String(body.notes || "").trim().slice(0, 300), examiner: req.user._id, examinerName: req.user.name };
  await StudentPlan.updateOne({ student: student._id }, { $push: { juzTests: test }, $setOnInsert: { reviewCycleDays: 14 } }, { upsert: true, runValidators: true });
  await audit.record(req.user, { action: "student.juz_test", entity: { type: "student", id: student._id, label: student.fullName }, summary: `اختبار الجزء ${juz} لـ${student.fullName}: ${result === "pass" ? "ناجح" : "إعادة"}${grade !== null ? ` (${grade})` : ""}` });
  res.status(201).json({ success: true, data: { ok: true } });
});

// DELETE /api/students/:id/plan/tests/:testId
exports.removeJuzTest = catchAsync(async (req, res) => {
  const student = await loadStudent(req);
  const testId = assertObjectId(req.params.testId, "الاختبار غير موجود");
  const r = await StudentPlan.updateOne({ student: student._id }, { $pull: { juzTests: { _id: testId } } });
  if (!r.modifiedCount) throw new AppError("الاختبار غير موجود", 404);
  await audit.record(req.user, { action: "student.juz_test.remove", entity: { type: "student", id: student._id, label: student.fullName }, summary: `حذف اختبار جزء لـ${student.fullName}` });
  res.json({ success: true, data: { ok: true } });
});
