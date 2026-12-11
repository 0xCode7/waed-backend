// موضع القراءة في المصحف — لكل مستخدم موضعه فقط (لا يقرأ أحد موضع غيره)
const QuranPosition = require("../models/quranPositionModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { ayahCount } = require("../utils/quran");
const crypto = require("crypto");
const manifest = require("../data/quran-mushaf-manifest.json");

const MUSHAF_VERSION = "v1.1.1";
const MUSHAF_ORIGIN = `https://cdn.quran.ws/svg/pages/${MUSHAF_VERSION}`;
const MUSHAF_CACHE_LIMIT = 12;
const mushafFiles = new Map(manifest.files.map((file) => [file.name, file]));
const mushafCache = new Map();

function pageFile(page, extension) {
  const value = Number(page);
  if (!Number.isInteger(value) || value < 1 || value > 604) throw new AppError("رقم صفحة المصحف غير صحيح", 400);
  return `hafs-kfqc/${String(value).padStart(3, "0")}.${extension}`;
}

async function verifiedMushafFile(name) {
  if (mushafCache.has(name)) {
    const value = mushafCache.get(name);
    mushafCache.delete(name);
    mushafCache.set(name, value);
    return value;
  }
  const expected = mushafFiles.get(name);
  if (!expected) throw new AppError("صفحة المصحف غير متاحة", 404);
  const response = await fetch(`${MUSHAF_ORIGIN}/${name}`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new AppError("تعذر تحميل صفحة المصحف الموثقة", 503);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length !== expected.bytes || crypto.createHash("sha256").update(buffer).digest("hex") !== expected.sha256) {
    throw new AppError("فشل التحقق من سلامة صفحة المصحف", 502);
  }
  mushafCache.set(name, buffer);
  if (mushafCache.size > MUSHAF_CACHE_LIMIT) mushafCache.delete(mushafCache.keys().next().value);
  return buffer;
}

// صفحات مصحف المدينة (حفص، KFQC) تمر عبر خادم WAED وتتحقق من بصمة الإصدار قبل العرض.
exports.getMushafPage = catchAsync(async (req, res) => {
  const extension = req.params.extension;
  if (!['svg', 'json'].includes(extension)) throw new AppError("نوع ملف المصحف غير صحيح", 404);
  const name = pageFile(req.params.page, extension);
  const buffer = await verifiedMushafFile(name);
  res.set({
    "Content-Type": extension === "svg" ? "image/svg+xml; charset=utf-8" : "application/json; charset=utf-8",
    "Cache-Control": "public, max-age=604800, immutable",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "X-Quran-Source": "KFGQPC-Madinah-Hafs",
  });
  res.send(buffer);
});

exports.getMushafManifest = (req, res) => res.json({
  success: true,
  data: {
    edition: "Madinah Mushaf, Hafs, KFGQPC",
    pages: 604,
    version: MUSHAF_VERSION,
    attribution: "King Fahd Glorious Quran Printing Complex; ayah polygons: quran-ws/quran-svg CC BY 4.0",
    usage: "https://qurancomplex.gov.sa/mushaf-printing/",
  },
});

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
