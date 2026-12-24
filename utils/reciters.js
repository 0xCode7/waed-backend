// قراء بملف واحد لكل سورة وتوقيت لكل آية (mp3quran.net) — مصدر التشغيل المتصل وتظليل الآية في المصحف.
// القائمة ثابتة في data/quran-reciters.json: كل قارئ فيها فُحصت توقيتاته مقابل طول ملف الصوت الفعلي.
// المعرّف ar.mp3quran.<id> لحفص، وar.mp3quran.<رواية>.<id> لغيرها (الرواية تُعرف من المعرّف وحده). يطابق صيغة القراء المستخدمة في واجبات الاستماع والأتمتة، فلا تغيير في البيانات المحفوظة.
const rows = require('../data/quran-reciters.json');
const AppError = require('./appError');
const { RIWAYAT, ayahCountIn } = require('./riwayat');

const PREFIX = 'ar.mp3quran.';
const API = 'https://www.mp3quran.net/api/v3/ayat_timing';
const MAX_CACHE = 600;
const editionOf = ({ id, riwayah }) => `${PREFIX}${riwayah ? `${riwayah}.` : ''}${id}`;
const byEdition = new Map(rows.map((row) => [editionOf(row), row]));
const cache = new Map();
const pending = new Map();

const catalog = rows.map((row) => ({ id: editionOf(row), name: row.name, style: row.style, note: row.note, legacy: row.legacy, surahs: row.surahs, riwayah: row.riwayah || 'hafs' }));
const isTimed = (edition) => String(edition).startsWith(PREFIX);
const riwayahOf = (edition) => {
  const part = isTimed(edition) ? String(edition).slice(PREFIX.length).split('.')[0] : '';
  return RIWAYAT.includes(part) ? part : 'hafs';
};
const ayahCountOf = (edition, surah) => ayahCountIn(riwayahOf(edition), surah);
// قارئ من القائمة الحالية ولديه السورة (القراء القدامى خارج القائمة يُقبلون كما كانوا)
const hasSurah = (edition, surah) => {
  if (!isTimed(edition)) return true;
  const row = byEdition.get(String(edition));
  return Boolean(row && (!row.surahs || row.surahs.includes(surah)));
};

// قراء Islamic Network القدامى: الجودة المتاحة تختلف حسب القارئ (طلب 128 لهؤلاء يرجع 403)
const BITRATES = { 'ar.abdullahbasfar': 192, 'ar.abdurrahmaansudais': 192, 'ar.hanirifai': 192, 'ar.abdulsamad': 64, 'ar.saoodshuraym': 64, 'ar.aymanswoaid': 64 };
const bitrateOf = (edition) => BITRATES[edition] || 128;

// رد المصدر ← [[بداية, نهاية], …] بعدد آيات السورة، أو null إن كان ناقصًا أو غير مرتب.
// آية رقم 0 (الاستعاذة والبسملة) تُضم لبداية الآية الأولى.
function parseTimings(list, count) {
  if (!Array.isArray(list)) return null;
  const intro = list.find((x) => x?.ayah === 0);
  const ayahs = list.filter((x) => x?.ayah > 0).sort((a, b) => a.ayah - b.ayah);
  if (ayahs.length !== count || ayahs.some((x, i) => x.ayah !== i + 1 || !Number.isFinite(x.start_time) || !Number.isFinite(x.end_time))) return null;
  const starts = ayahs.map((x) => x.start_time);
  if (intro && Number.isFinite(intro.start_time) && intro.start_time < starts[0]) starts[0] = intro.start_time;
  const out = ayahs.map((x, i) => [starts[i], i + 1 < count ? Math.min(x.end_time, starts[i + 1]) : x.end_time]);
  return out.every(([start, end], i) => start >= 0 && end > start && (i === 0 || start > out[i - 1][0])) ? out : null;
}

async function load(edition, row, surah) {
  let body = null;
  try {
    const response = await fetch(`${API}?surah=${surah}&read=${row.id}`, { signal: AbortSignal.timeout(10000) });
    if (response.ok) body = await response.json();
  } catch { body = null; }
  if (!body) throw new AppError('تعذر تحميل توقيت الآيات، حاول مرة أخرى', 502);
  const ayahs = parseTimings(body, ayahCountOf(edition, surah));
  if (!ayahs) throw new AppError('توقيت الآيات غير متاح لهذه السورة بصوت هذا القارئ', 404);
  return { edition, surah, url: `${row.folder}${String(surah).padStart(3, '0')}.mp3`, ayahs };
}

async function timings(edition, surah) {
  const row = byEdition.get(edition);
  if (!row || !Number.isInteger(surah) || surah < 1 || surah > 114) throw new AppError('بيانات المقطع غير صحيحة', 400);
  if (row.surahs && !row.surahs.includes(surah)) throw new AppError('هذه السورة غير متاحة بصوت هذا القارئ', 404);
  const key = `${edition}:${surah}`;
  if (cache.has(key)) return cache.get(key);
  if (!pending.has(key)) pending.set(key, load(edition, row, surah).finally(() => pending.delete(key)));
  const value = await pending.get(key);
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(key, value);
  return value;
}

module.exports = { catalog, isTimed, riwayahOf, ayahCountOf, hasSurah, bitrateOf, parseTimings, timings };
