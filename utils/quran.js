// أسماء السور وعدد آياتها (رواية حفص) — للتحقق من مقاطع الحفظ والمراجعة وحساب عدد الآيات
const SURAHS = [
  ["الفاتحة", 7], ["البقرة", 286], ["آل عمران", 200], ["النساء", 176], ["المائدة", 120],
  ["الأنعام", 165], ["الأعراف", 206], ["الأنفال", 75], ["التوبة", 129], ["يونس", 109],
  ["هود", 123], ["يوسف", 111], ["الرعد", 43], ["إبراهيم", 52], ["الحجر", 99],
  ["النحل", 128], ["الإسراء", 111], ["الكهف", 110], ["مريم", 98], ["طه", 135],
  ["الأنبياء", 112], ["الحج", 78], ["المؤمنون", 118], ["النور", 64], ["الفرقان", 77],
  ["الشعراء", 227], ["النمل", 93], ["القصص", 88], ["العنكبوت", 69], ["الروم", 60],
  ["لقمان", 34], ["السجدة", 30], ["الأحزاب", 73], ["سبأ", 54], ["فاطر", 45],
  ["يس", 83], ["الصافات", 182], ["ص", 88], ["الزمر", 75], ["غافر", 85],
  ["فصلت", 54], ["الشورى", 53], ["الزخرف", 89], ["الدخان", 59], ["الجاثية", 37],
  ["الأحقاف", 35], ["محمد", 38], ["الفتح", 29], ["الحجرات", 18], ["ق", 45],
  ["الذاريات", 60], ["الطور", 49], ["النجم", 62], ["القمر", 55], ["الرحمن", 78],
  ["الواقعة", 96], ["الحديد", 29], ["المجادلة", 22], ["الحشر", 24], ["الممتحنة", 13],
  ["الصف", 14], ["الجمعة", 11], ["المنافقون", 11], ["التغابن", 18], ["الطلاق", 12],
  ["التحريم", 12], ["الملك", 30], ["القلم", 52], ["الحاقة", 52], ["المعارج", 44],
  ["نوح", 28], ["الجن", 28], ["المزمل", 20], ["المدثر", 56], ["القيامة", 40],
  ["الإنسان", 31], ["المرسلات", 50], ["النبأ", 40], ["النازعات", 46], ["عبس", 42],
  ["التكوير", 29], ["الانفطار", 19], ["المطففين", 36], ["الانشقاق", 25], ["البروج", 22],
  ["الطارق", 17], ["الأعلى", 19], ["الغاشية", 26], ["الفجر", 30], ["البلد", 20],
  ["الشمس", 15], ["الليل", 21], ["الضحى", 11], ["الشرح", 8], ["التين", 8],
  ["العلق", 19], ["القدر", 5], ["البينة", 8], ["الزلزلة", 8], ["العاديات", 11],
  ["القارعة", 11], ["التكاثر", 8], ["العصر", 3], ["الهمزة", 9], ["الفيل", 5],
  ["قريش", 4], ["الماعون", 7], ["الكوثر", 3], ["الكافرون", 6], ["النصر", 3],
  ["المسد", 5], ["الإخلاص", 4], ["الفلق", 5], ["الناس", 6],
];

const surahName = (number) => SURAHS[number - 1]?.[0] ?? null;
const ayahCount = (number) => SURAHS[number - 1]?.[1] ?? 0;

// عدد آيات المقطع (من/إلى داخل نفس السورة)
const spansSurahs = (portion) => Boolean(portion?.toSurah && portion.toSurah > portion.surah);

const rangeAyahs = (portion) => {
  if (!portion?.surah || !portion.fromAyah || !portion.toAyah) return 0;
  if (!spansSurahs(portion)) return portion.toAyah - portion.fromAyah + 1;
  let total = ayahCount(portion.surah) - portion.fromAyah + 1 + portion.toAyah;
  for (let s = portion.surah + 1; s < portion.toSurah; s += 1) total += ayahCount(s);
  return total;
};

// "الملك من 1 إلى 10" — صيغة لفظية لأن "1-10" تظهر معكوسة بصريًا في اتجاه RTL
// المقطع + المقاطع المتفرقة المضافة معه
const portionAyahs = (portion) => rangeAyahs(portion) + (portion?.extra || []).reduce((sum, item) => sum + rangeAyahs(item), 0);

function formatPortion(portion) {
  const first = formatRange(portion);
  if (!first || !portion.extra?.length) return first;
  return [first, ...portion.extra.map(formatRange).filter(Boolean)].join("، ");
}

function formatRange(portion) {
  if (!portion?.surah) return null;
  const name = surahName(portion.surah);
  if (!portion.fromAyah) return name;
  if (spansSurahs(portion)) return `من سورة ${name} إلى سورة ${surahName(portion.toSurah)}`;
  return portion.fromAyah === portion.toAyah
    ? `${name} آية ${portion.fromAyah}`
    : `${name} من ${portion.fromAyah} إلى ${portion.toAyah}`;
}

module.exports = { SURAHS, surahName, ayahCount, portionAyahs, formatPortion };
