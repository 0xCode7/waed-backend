// موضع القراءة في المصحف — لكل مستخدم موضعه فقط (لا يقرأ أحد موضع غيره)
const QuranPosition = require("../models/quranPositionModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { ayahCount } = require("../utils/quran");

const view = (doc) => (doc ? { page: doc.page, surah: doc.surah ?? null, ayah: doc.ayah ?? null, updatedAt: doc.updatedAt } : null);

// GET /api/quran/position
exports.getPosition = catchAsync(async (req, res) => {
  const doc = await QuranPosition.findOne({ user: req.user._id }).lean();
  res.json({ success: true, data: view(doc) });
});

// PUT /api/quran/position { page, surah?, ayah? }
exports.savePosition = catchAsync(async (req, res) => {
  const { page, surah, ayah } = req.body || {};
  if (!Number.isInteger(page) || page < 1 || page > 604) throw new AppError("رقم الصفحة غير صحيح", 400);
  const set = { page };
  const unset = {};
  if (surah === undefined || surah === null) {
    if (ayah !== undefined && ayah !== null) throw new AppError("حدد السورة مع الآية", 400);
    Object.assign(unset, { surah: 1, ayah: 1 });
  } else {
    if (!Number.isInteger(surah) || surah < 1 || surah > 114) throw new AppError("رقم السورة غير صحيح", 400);
    set.surah = surah;
    if (ayah === undefined || ayah === null) unset.ayah = 1;
    else if (!Number.isInteger(ayah) || ayah < 1 || ayah > ayahCount(surah)) throw new AppError("رقم الآية غير صحيح", 400);
    else set.ayah = ayah;
  }
  const update = { $set: set };
  if (Object.keys(unset).length) update.$unset = unset;
  const doc = await QuranPosition.findOneAndUpdate({ user: req.user._id }, update, { upsert: true, returnDocument: "after", runValidators: true }).lean();
  res.json({ success: true, data: view(doc) });
});
