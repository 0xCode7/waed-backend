// مدة تلاوة الآية من ترويسة ملف MP3 (Xing/Info: عدد الإطارات) — طلب Range صغير (4KB) مرة واحدة لكل ملف ثم ذاكرة مؤقتة.
// تُستخدم لرفض نقاط تأكيد الاستماع الأسرع من التلاوة الفعلية (مع هامش لأقصى سرعة في المشغل).
// أي فشل (شبكة، ترويسة غير متوقعة) يعيد null فيُستخدم الحد الأدنى العام — لا يُحرم استماع حقيقي بسبب خطأ خارجي.
const { SURAHS } = require('./quran');
const reciters = require('./reciters');

const CDN = 'https://cdn.islamic.network/quran/audio';
const EDITION = /^ar\.[a-z0-9._-]+$/i;
const cache = new Map();
const MAX_CACHE = 5000;
const SAMPLE_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

// ترويسة MP3 → المدة بالمللي ثانية، أو null إن لم توجد ترويسة Xing/Info بعدد الإطارات
function durationFromHeader(buf) {
  const d = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let i = 0;
  if (d.slice(0, 3).toString('latin1') === 'ID3' && d.length > 10) i = 10 + ((d[6] << 21) | (d[7] << 14) | (d[8] << 7) | d[9]);
  while (i < d.length - 4 && !(d[i] === 0xff && (d[i + 1] & 0xe0) === 0xe0)) i += 1;
  if (i >= d.length - 4) return null;
  const version = (d[i + 1] >> 3) & 3;
  const rate = SAMPLE_RATES[version]?.[(d[i + 2] >> 2) & 3];
  if (!rate) return null;
  const tag = [d.indexOf('Xing', i, 'latin1'), d.indexOf('Info', i, 'latin1')].filter((x) => x >= 0 && x < i + 200)[0];
  if (tag === undefined || tag + 12 > d.length) return null;
  const flags = d.readUInt32BE(tag + 4);
  if (!(flags & 1)) return null;
  const frames = d.readUInt32BE(tag + 8);
  if (!frames) return null;
  return Math.round((frames * (version === 3 ? 1152 : 576) * 1000) / rate);
}

const globalAyah = (surah, ayah) => SURAHS.slice(0, surah - 1).reduce((n, s) => n + s[1], 0) + ayah;

async function ayahDurationMs(edition, surah, ayah) {
  if (!EDITION.test(String(edition))) return null;
  if (reciters.isTimed(edition)) {
    try {
      const { ayahs } = await reciters.timings(String(edition), surah);
      const [start, end] = ayahs[ayah - 1];
      return end - start;
    } catch { return null; }
  }
  const url = `${CDN}/${reciters.bitrateOf(edition)}/${edition}/${globalAyah(surah, ayah)}.mp3`;
  if (cache.has(url)) return cache.get(url);
  let value = null;
  try {
    const res = await fetch(url, { headers: { Range: 'bytes=0-4095' }, signal: AbortSignal.timeout(6000) });
    if (res.ok) value = durationFromHeader(Buffer.from(await res.arrayBuffer()));
  } catch { value = null; }
  // الفشل لا يُخزن طويلًا حتى تُعاد المحاولة لاحقًا
  if (value !== null) {
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(url, value);
  }
  return value;
}

module.exports = { durationFromHeader, ayahDurationMs, globalAyah };
