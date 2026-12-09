// عضوية مجموعات البرامج: الطالب الملتحق (enrolled) بمجموعة برنامج يُعامل كطالب في تلك "الحلقة"
// للجلسات والحضور والمتابعة والواجبات — دون تغيير حلقته التقليدية (Student.halaqa).
const Enrollment = require("../models/enrollmentModel");
const AppError = require("./appError");

// رابط اجتماع خارجي: https فقط، بدون بيانات دخول مضمنة (user:pass@). "" أو null = حذف الرابط.
function parseMeetingLink(value) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 500) throw new AppError("رابط الاجتماع غير صحيح", 400);
  let url;
  try { url = new URL(value.trim()); } catch { throw new AppError("رابط الاجتماع غير صحيح", 400); }
  if (url.protocol !== "https:") throw new AppError("رابط الاجتماع يجب أن يبدأ بـ https://", 400);
  if (url.username || url.password) throw new AppError("لا تضع اسم مستخدم أو كلمة مرور داخل رابط الاجتماع", 400);
  return url.toString();
}

const toIds = (ids) => (ids || []).filter(Boolean);

// الطلاب الملتحقون حاليًا بمجموعات معينة
async function enrolledStudentIds(groupIds) {
  const ids = toIds(groupIds);
  if (!ids.length) return [];
  return Enrollment.distinct("student", { group: { $in: ids }, status: "enrolled" });
}

// عدد الملتحقين لكل مجموعة
async function enrolledCounts(groupIds) {
  const ids = toIds(groupIds);
  const rows = ids.length ? await Enrollment.aggregate([
    { $match: { group: { $in: ids }, status: "enrolled" } },
    { $group: { _id: "$group", count: { $sum: 1 } } },
  ]) : [];
  const map = new Map(rows.map((row) => [String(row._id), row.count]));
  return (id) => map.get(String(id)) || 0;
}

// هل للطالب تسجيل (حالي أو سابق) في إحدى هذه المجموعات؟ — للوصول لملفه وسجله
async function hasGroupEnrollment(studentId, groupIds) {
  const ids = toIds(groupIds);
  if (!ids.length) return false;
  return Boolean(await Enrollment.exists({ student: studentId, group: { $in: ids }, status: { $in: ["enrolled", "suspended", "completed"] } }));
}

// الطلاب الملتحقون حاليًا بأي برنامج (لاستبعادهم من "بدون حلقة")
const studentsInPrograms = () => Enrollment.distinct("student", { status: "enrolled" });

module.exports = { parseMeetingLink, enrolledStudentIds, enrolledCounts, hasGroupEnrollment, studentsInPrograms };
