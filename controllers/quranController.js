// موضع القراءة في المصحف — لكل مستخدم موضعه فقط (لا يقرأ أحد موضع غيره)
const QuranPosition = require("../models/quranPositionModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");
const { ayahCount } = require("../utils/quran");
const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");
const zlib = require("zlib");
const { promisify } = require("util");
const manifest = require("../data/quran-mushaf-manifest.json");
// بصمات صفحات الروايات الأخرى (ورش، قالون، الدوري، شعبة): الاسم ← [الحجم، SHA-256]
const riwayatManifest = require("../data/quran-riwayat-manifest.json");
const { RIWAYAT } = require("../utils/riwayat");

const MUSHAF_VERSION = "v1.1.1";
const MUSHAF_ORIGIN = `https://cdn.quran.ws/svg/pages/${MUSHAF_VERSION}`;
const MUSHAF_CACHE_LIMIT = 12;
const mushafFiles = new Map(manifest.files.map((file) => [file.name, file]));
for (const [name, [bytes, sha256]] of Object.entries(riwayatManifest.files)) mushafFiles.set(name, { name, bytes, sha256 });
const mushafCache = new Map();
const pendingMushafFiles = new Map();
const gzip = promisify(zlib.gzip);
// النسخة المضغوطة لكل ملف محمّل في الذاكرة (تُحذف مع الأصل) — SVG الصفحة يصغر لحوالي الربع
const compressed = new WeakMap();
function gzipped(buffer) {
  if (!compressed.has(buffer)) compressed.set(buffer, gzip(buffer));
  return compressed.get(buffer);
}
const MUSHAF_DISK_DIR = process.env.QURAN_MUSHAF_CACHE_DIR || path.join(process.cwd(), "storage", "quran-mushaf-v1.1.1");

const digest = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

async function verifiedDiskFile(name, expected) {
  const target = path.join(MUSHAF_DISK_DIR, name);
  try {
    const buffer = await fs.readFile(target);
    if (buffer.length === expected.bytes && digest(buffer) === expected.sha256) return buffer;
    await fs.rm(target, { force: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return null;
}

const MIN_FREE_BYTES = 3 * 1024 ** 3;
async function roomyDisk() {
  try {
    await fs.mkdir(MUSHAF_DISK_DIR, { recursive: true });
    const { bavail, bsize } = await fs.statfs(MUSHAF_DISK_DIR);
    return bavail * bsize > MIN_FREE_BYTES;
  } catch { return false; }
}

async function downloadMushafFile(name, expected) {
  const existing = await verifiedDiskFile(name, expected);
  if (existing) return existing;
  const response = await fetch(`${MUSHAF_ORIGIN}/${name}`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new AppError("تعذر تحميل صفحة المصحف الموثقة", 503);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length !== expected.bytes || digest(buffer) !== expected.sha256) {
    throw new AppError("فشل التحقق من سلامة صفحة المصحف", 502);
  }
  // الروايات الأخرى اختيارية (حوالي 1.2GB لو فُتحت كلها): لا تُخزن إن كانت مساحة الخادم قليلة، وتُجلب عند الطلب
  if (!name.startsWith("hafs-") && !(await roomyDisk())) return buffer;
  const target = path.join(MUSHAF_DISK_DIR, name);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    await fs.writeFile(temporary, buffer, { flag: "wx", mode: 0o644 });
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
  return buffer;
}

function pageFile(page, extension, riwayah = "hafs") {
  if (!RIWAYAT.includes(riwayah)) throw new AppError("الرواية غير متاحة", 404);
  const value = Number(page);
  if (!Number.isInteger(value) || value < 1 || value > 604) throw new AppError("رقم صفحة المصحف غير صحيح", 400);
  return `${riwayah}-kfqc/${String(value).padStart(3, "0")}.${extension}`;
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
  if (!pendingMushafFiles.has(name)) pendingMushafFiles.set(name, downloadMushafFile(name, expected));
  let buffer;
  try { buffer = await pendingMushafFiles.get(name); } finally { pendingMushafFiles.delete(name); }
  mushafCache.set(name, buffer);
  if (mushafCache.size > MUSHAF_CACHE_LIMIT) mushafCache.delete(mushafCache.keys().next().value);
  return buffer;
}

// صفحات مصحف المدينة (KFQC: حفص والروايات الأخرى) تمر عبر خادم WAED وتتحقق من بصمة الإصدار قبل العرض.
exports.getMushafPage = catchAsync(async (req, res) => {
  const extension = req.params.extension;
  if (!['svg', 'json'].includes(extension)) throw new AppError("نوع ملف المصحف غير صحيح", 404);
  const name = pageFile(req.params.page, extension, req.params.riwayah);
  const buffer = await verifiedMushafFile(name);
  res.set({
    "Content-Type": extension === "svg" ? "image/svg+xml; charset=utf-8" : "application/json; charset=utf-8",
    "Cache-Control": "public, max-age=604800, immutable",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "X-Quran-Source": `KFGQPC-Madinah-${name[0].toUpperCase()}${name.slice(1, name.indexOf("-"))}`,
  });
  res.vary("Accept-Encoding");
  if (req.acceptsEncodings("gzip", "identity") === "gzip") {
    res.set("Content-Encoding", "gzip");
    return res.send(await gzipped(buffer));
  }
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
    cache: "persistent-verified-disk",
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
