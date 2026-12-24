// «يوم الهمة»: المعلم يكتب المطلوب لكل طالب → ينشر → بطاقة في غرفة الحلقة + إشعار لكل ولي أمر بمهمة ابنه.
// الكتابة: الإدارة أو معلم الحلقة أو مشرفها. القراءة: الطاقم ضمن النطاق.
const HemmaDay = require("../models/hemmaDayModel");
const Student = require("../models/studentModel");
const Homework = require("../models/homeworkModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { assertObjectId } = require("../utils/validation");
const { canAccessHalaqa } = require("../utils/scope");
const { enrolledStudentIds } = require("../utils/enrollment");
const { notify } = require("../utils/notify");
const { today } = require("../utils/dates");
const audit = require("../utils/audit");
const { postToHalaqaRoom } = require("./chatController");
const { formatPortion } = require("../utils/quran");

const { HEMMA_RESULTS } = HemmaDay;
const NOT_FOUND = "يوم الهمة غير موجود أو ليس ضمن صلاحياتك";
const firstName = (name = "") => name.split(" ")[0];
const shortName = (name = "") => name.split(" ").slice(0, 2).join(" ");

function canWrite(user, halaqa) {
  if (user.role === "admin") return true;
  if (user.role === "teacher" && String(halaqa.teacher) === String(user._id)) return true;
  return user.role === "supervisor" && String(halaqa.supervisor || "") === String(user._id);
}

async function rosterOf(halaqa) {
  const enrolled = await enrolledStudentIds([halaqa._id]);
  return Student.find({ $or: [{ halaqa: halaqa._id }, { _id: { $in: enrolled } }], active: true })
    .select("fullName gender parent userAccount").sort("fullName").lean();
}

async function load(user, id, { write = false } = {}) {
  const hemma = await HemmaDay.findById(assertObjectId(id));
  if (!hemma) throw new AppError(NOT_FOUND, 404);
  const halaqa = await canAccessHalaqa(user, hemma.halaqa);
  if (!halaqa) throw new AppError(NOT_FOUND, 404);
  if (write && !canWrite(user, halaqa)) throw new AppError("التعديل لمعلم الحلقة أو مشرفها أو الإدارة", 403);
  return { hemma, halaqa };
}

const serialize = (hemma, halaqa, students = []) => {
  const names = new Map(students.map((s) => [String(s._id), s.fullName]));
  return {
    _id: hemma._id, halaqa: { _id: halaqa._id, name: halaqa.name }, day: hemma.day, title: hemma.title, note: hemma.note || null,
    status: hemma.status, publishedAt: hemma.publishedAt || null,
    items: hemma.items.map((item) => ({ student: { _id: item.student, name: names.get(String(item.student)) || null }, task: item.task, result: item.result || null })),
  };
};

function parseItems(input, allowed) {
  if (!Array.isArray(input)) throw new AppError("قائمة المطلوب غير صحيحة", 400);
  const seen = new Set();
  const items = [];
  for (const raw of input) {
    const student = String(raw?.student || "");
    if (!allowed.has(student) || seen.has(student)) continue;
    const task = typeof raw.task === "string" ? raw.task.trim().replace(/\s+/g, " ") : "";
    if (!task) continue;
    if (task.length > 200) throw new AppError("المطلوب لكل طالب أقصاه 200 حرف", 400);
    const result = raw.result === undefined || raw.result === null || raw.result === "" ? null : String(raw.result);
    if (result && !HEMMA_RESULTS.includes(result)) throw new AppError("نتيجة غير صحيحة", 400);
    seen.add(student);
    items.push({ student, task, result });
  }
  return items;
}

function parseDay(value) {
  const day = String(value || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(new Date(`${day}T12:00:00Z`).getTime())) throw new AppError("اختر يوم الهمة", 400);
  return day;
}

// اقتراح المطلوب لكل طالب من واجباته المفتوحة (الحفظ ثم المراجعة) — المعلم يعدّل بحرية
async function suggestions(studentIds) {
  const pending = await Homework.find({ student: { $in: studentIds }, status: "pending" })
    .select("student type portion description createdAt").sort("-createdAt").lean();
  const out = new Map();
  const label = { memorization: "حفظ", review: "مراجعة", far_review: "مراجعة كبرى" };
  for (const hw of pending) {
    const key = String(hw.student);
    if (out.has(key) || !label[hw.type] || !hw.portion?.surah) continue;
    out.set(key, `${label[hw.type]} ${formatPortion(hw.portion)}`);
  }
  return out;
}

// GET /api/hemma?halaqa= — أيام الهمة للحلقة (الأحدث أولًا) + الطلاب واقتراحات المطلوب لإنشاء يوم جديد
exports.list = catchAsync(async (req, res) => {
  const halaqa = await canAccessHalaqa(req.user, assertObjectId(String(req.query.halaqa || ""), "اختر الحلقة"));
  if (!halaqa) throw new AppError("الحلقة غير موجودة أو ليست ضمن صلاحياتك", 404);
  const [list, students] = await Promise.all([
    HemmaDay.find({ halaqa: halaqa._id, status: { $ne: "cancelled" } }).sort("-day").limit(24),
    rosterOf(halaqa),
  ]);
  const suggest = await suggestions(students.map((s) => s._id));
  res.json({
    success: true,
    data: {
      halaqa: { _id: halaqa._id, name: halaqa.name }, canWrite: canWrite(req.user, halaqa),
      students: students.map((s) => ({ _id: s._id, name: s.fullName, suggestion: suggest.get(String(s._id)) || null })),
      items: list.map((h) => serialize(h, halaqa, students)),
    },
  });
});

// POST /api/hemma { halaqa, day, title?, note?, items: [{ student, task }] } — مسودة
exports.create = catchAsync(async (req, res) => {
  const halaqa = await canAccessHalaqa(req.user, assertObjectId(String(req.body?.halaqa || ""), "اختر الحلقة"));
  if (!halaqa) throw new AppError("الحلقة غير موجودة أو ليست ضمن صلاحياتك", 404);
  if (!canWrite(req.user, halaqa)) throw new AppError("الإنشاء لمعلم الحلقة أو مشرفها أو الإدارة", 403);
  const day = parseDay(req.body?.day);
  if (day < today()) throw new AppError("يوم الهمة لازم يكون النهارده أو بعد كده", 400);
  const students = await rosterOf(halaqa);
  const items = parseItems(req.body?.items || [], new Set(students.map((s) => String(s._id))));
  if (!items.length) throw new AppError("اكتب المطلوب لطالب واحد على الأقل", 400);
  const title = typeof req.body?.title === "string" && req.body.title.trim() ? req.body.title.trim().slice(0, 80) : "يوم الهمة";
  const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 300) : undefined;
  let hemma;
  try {
    hemma = await HemmaDay.create({ halaqa: halaqa._id, day, title, note, items, createdBy: req.user._id });
  } catch (error) {
    if (error.code === 11000) throw new AppError("فيه يوم همة للحلقة في نفس اليوم. عدّله بدل ما تعمل جديد", 409);
    throw error;
  }
  res.status(201).json({ success: true, message: "اتحفظ كمسودة", data: serialize(hemma, halaqa, students) });
});

// PATCH /api/hemma/:id { title?, note?, items? } — تعديل المطلوب أو تسجيل النتائج (المنشور يحدّث بطاقة الغرفة)
exports.update = catchAsync(async (req, res) => {
  const { hemma, halaqa } = await load(req.user, req.params.id, { write: true });
  if (hemma.status === "cancelled") throw new AppError("يوم الهمة ملغى", 400);
  const students = await rosterOf(halaqa);
  if (req.body?.items !== undefined) {
    const allowed = new Set([...students.map((s) => String(s._id)), ...hemma.items.map((i) => String(i.student))]);
    const items = parseItems(req.body.items, allowed);
    if (!items.length) throw new AppError("اكتب المطلوب لطالب واحد على الأقل", 400);
    hemma.items = items;
  }
  if (typeof req.body?.title === "string" && req.body.title.trim()) hemma.title = req.body.title.trim().slice(0, 80);
  if (typeof req.body?.note === "string") hemma.note = req.body.note.trim().slice(0, 300);
  if (req.body?.day !== undefined && hemma.status === "draft") hemma.day = parseDay(req.body.day);
  await hemma.save();
  if (hemma.status === "published") await postCard(hemma, halaqa, req.user, students, { onlyIfExists: true });
  res.json({ success: true, message: "تم الحفظ", data: serialize(hemma, halaqa, students) });
});

async function postCard(hemma, halaqa, user, students, { onlyIfExists = false } = {}) {
  const byId = new Map(students.map((s) => [String(s._id), s]));
  const girls = students.filter((s) => s.gender === "female").length > students.length / 2;
  await postToHalaqaRoom({
    halaqaId: halaqa._id, sender: user, kind: "hemma_day", onlyIfExists,
    text: `💪 ${hemma.title} — ${hemma.day}`,
    payload: {
      hemma: String(hemma._id), title: hemma.title, day: hemma.day, note: hemma.note || null, girls,
      items: hemma.items.filter((i) => byId.has(String(i.student))).map((i) => ({ name: shortName(byId.get(String(i.student)).fullName), task: i.task, result: i.result || null })),
    },
    key: `hemma-${hemma._id}`,
  });
}

// POST /api/hemma/:id/publish — بطاقة في غرفة الحلقة + إشعار لكل ولي أمر بمهمة ابنه
exports.publish = catchAsync(async (req, res) => {
  const { hemma, halaqa } = await load(req.user, req.params.id, { write: true });
  if (hemma.status !== "draft") throw new AppError("يوم الهمة منشور بالفعل", 400);
  const students = await rosterOf(halaqa);
  Object.assign(hemma, { status: "published", publishedBy: req.user._id, publishedAt: new Date() });
  await hemma.save();
  await postCard(hemma, halaqa, req.user, students);
  const byId = new Map(students.map((s) => [String(s._id), s]));
  await notify(hemma.items.flatMap((item) => {
    const student = byId.get(String(item.student));
    if (!student) return [];
    const name = firstName(student.fullName);
    return [
      student.parent && {
        user: student.parent, type: "followup", key: `hemma:${hemma._id}:${student._id}:p`,
        title: `${hemma.title} (${hemma.day}) — المطلوب من ${name}`, body: item.task, link: `/dashboard/children/${student._id}`,
      },
      student.userAccount && {
        user: student.userAccount, type: "followup", key: `hemma:${hemma._id}:${student._id}:s`,
        title: `${hemma.title} (${hemma.day})`, body: `المطلوب منك: ${item.task}`, link: "/dashboard",
      },
    ].filter(Boolean);
  }));
  await audit.record(req.user, {
    action: "hemma.publish", entity: { type: "hemma_day", id: hemma._id, label: `${halaqa.name} — ${hemma.day}` },
    summary: `نشر ${hemma.title} لحلقة ${halaqa.name} (${hemma.items.length} طالب)`,
  });
  res.json({ success: true, message: "اتنشر في غرفة الحلقة ووصل لأولياء الأمور", data: serialize(hemma, halaqa, students) });
});

// POST /api/hemma/:id/cancel — المسودة فقط (المنشور يتعدل ولا يُلغى بعد وصوله للأهالي)
exports.cancel = catchAsync(async (req, res) => {
  const { hemma, halaqa } = await load(req.user, req.params.id, { write: true });
  if (hemma.status !== "draft") throw new AppError("الإلغاء للمسودة فقط", 400);
  hemma.status = "cancelled";
  await hemma.save();
  res.json({ success: true, message: "تم إلغاء المسودة", data: serialize(hemma, halaqa) });
});

module.exports.helpers = { parseItems, canWrite };
