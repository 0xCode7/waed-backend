// كل الموديلات التي تحفظ ملفات في UPLOAD_DIR (chatStorage). التنظيف لا يحذف ملفًا يشير إليه أي منها.
// إضافة ميزة جديدة تخزن ملفات = إضافة سطر هنا (اسم الموديل + مسار حقل المفتاح).
const mongoose = require("mongoose");

const OWNERS = [
  ["Attachment", "storageKey"],
  ["SiteMedia", "storageKey"],
  ["InitiativeMedia", "storageKey"],
];

const modelOf = (name) => {
  try { return mongoose.model(name); } catch { return null; }
};

// المفاتيح المعروفة (المسجلة في أي موديل) من بين المفاتيح المعطاة
async function knownKeys(keys) {
  const known = new Set();
  if (!keys.length) return known;
  for (const [name, field] of OWNERS) {
    const model = modelOf(name);
    if (!model) continue;
    const docs = await model.find({ [field]: { $in: keys } }).select(field).lean();
    docs.forEach((doc) => known.add(field.split(".").reduce((value, part) => value?.[part], doc)));
  }
  return known;
}

const isKnown = async (key) => (await knownKeys([key])).has(key);

module.exports = { OWNERS, knownKeys, isKnown };
