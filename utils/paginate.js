// تقسيم صفحات موحد: ?page=&limit= مع ترتيب ثابت وبيانات وصفية موثوقة.
// لا يحمّل المجموعة كاملة في الذاكرة: skip/limit + countDocuments على نفس الفلتر (نفس نطاق الصلاحيات).
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

function pageParams(query = {}, { defaultLimit = DEFAULT_LIMIT, maxLimit = MAX_LIMIT } = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}

// buildQuery(q) يضيف populate/select على الاستعلام. sort يجب أن ينتهي بـ _id لضمان الثبات.
async function paginate(Model, filter, { page, limit, skip }, { sort = { createdAt: -1, _id: -1 }, buildQuery = (q) => q } = {}) {
  const [rows, total] = await Promise.all([
    buildQuery(Model.find(filter).sort(sort).skip(skip).limit(limit)).lean(),
    Model.countDocuments(filter),
  ]);
  return { data: rows, pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } };
}

module.exports = { pageParams, paginate, DEFAULT_LIMIT, MAX_LIMIT };
