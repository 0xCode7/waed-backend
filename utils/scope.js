// نطاق الوصول للبيانات التعليمية حسب الدور — مصدر واحد تستخدمه كل الـcontrollers.
// المعلم: الحلقات المسندة له حاليًا. المشرف: الحلقات التي يشرف عليها حاليًا. الإدارة: الكل.
const Halaqa = require("../models/halaqaModel");

const STAFF_ROLES = ["admin", "teacher", "supervisor"];

function halaqaFilterFor(user) {
  if (user.role === "admin") return {};
  if (user.role === "teacher") return { teacher: user._id };
  if (user.role === "supervisor") return { supervisor: user._id };
  return null;
}

// null = كل الحلقات (إدارة)، [] = لا شيء
async function scopedHalaqaIds(user) {
  const filter = halaqaFilterFor(user);
  if (filter === null) return [];
  if (!Object.keys(filter).length) return null;
  return (await Halaqa.find(filter).select("_id").lean()).map((item) => item._id);
}

// فلتر يضاف على أي استعلام فيه حقل halaqa
async function halaqaFieldScope(user, field = "halaqa") {
  const ids = await scopedHalaqaIds(user);
  return ids === null ? {} : { [field]: { $in: ids } };
}

async function canAccessHalaqa(user, halaqaId) {
  const filter = halaqaFilterFor(user);
  if (filter === null) return null;
  return Halaqa.findOne({ _id: halaqaId, ...filter });
}

module.exports = { STAFF_ROLES, halaqaFilterFor, scopedHalaqaIds, halaqaFieldScope, canAccessHalaqa };
