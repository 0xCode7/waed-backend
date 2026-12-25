// الخدمات العامة في الموقع بترتيبها الافتراضي
const SERVICE_KEYS = ["quran", "tafsir", "search", "listen", "quiz", "qibla", "prayer", "adhkar", "hijri", "khatma", "tasbeeh", "zakat"];
// خدمات أضيفت بعد أن حفظت الإدارة ترتيبها: تظهر بعد التي تسبقها حتى تُحفظ القائمة من جديد (الإخفاء من زر «ظاهرة»)
const ADDED_LATER = ["tafsir", "search", "quiz", "zakat"];

function withNewServices(saved) {
  if (!saved?.length) return SERVICE_KEYS.map((key, order) => ({ key, visible: true, order }));
  const items = [...saved].sort((a, b) => a.order - b.order).map(({ key, visible }) => ({ key, visible: visible !== false }));
  for (const key of ADDED_LATER) {
    if (items.some((x) => x.key === key)) continue;
    const before = items.findIndex((x) => x.key === SERVICE_KEYS[SERVICE_KEYS.indexOf(key) - 1]);
    items.splice(before < 0 ? items.length : before + 1, 0, { key, visible: true });
  }
  return items.map((x, order) => ({ ...x, order }));
}

module.exports = { SERVICE_KEYS, withNewServices };
