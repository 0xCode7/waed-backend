// حساب وقت أذان الفجر محليًا (بدون خدمة خارجية) بطريقة الهيئة المصرية العامة للمساحة: زاوية 19.5°.
// الدقة في حدود دقيقة — تكفي لنشر «نداء الفجر» بعد الأذان بدقائق.
const DEG = Math.PI / 180;
const FAJR_ANGLE = 19.5;
// افتراضي: القاهرة (يُغيَّر من إعدادات المبادرة)
const DEFAULT_LOCATION = Object.freeze({ lat: 30.0444, lng: 31.2357 });

const fix = (value, base) => ((value % base) + base) % base;

// موضع الشمس لليوم الجولياني jd: الميل وتعديل الزمن (بالساعات)
function sunPosition(jd) {
  const d = jd - 2451545.0;
  const g = fix(357.529 + 0.98560028 * d, 360);
  const q = fix(280.459 + 0.98564736 * d, 360);
  const L = fix(q + 1.915 * Math.sin(g * DEG) + 0.020 * Math.sin(2 * g * DEG), 360);
  const e = 23.439 - 0.00000036 * d;
  const RA = fix(Math.atan2(Math.cos(e * DEG) * Math.sin(L * DEG), Math.cos(L * DEG)) / DEG / 15, 24);
  const declination = Math.asin(Math.sin(e * DEG) * Math.sin(L * DEG)) / DEG;
  const equation = q / 15 - RA;
  return { declination, equation: equation > 12 ? equation - 24 : equation < -12 ? equation + 24 : equation };
}

// اليوم YYYY-MM-DD → لحظة أذان الفجر (Date بتوقيت عالمي). null لو تعذر الحساب (خطوط عرض قصوى)
function fajrTime(day, { lat, lng } = DEFAULT_LOCATION) {
  const [y, m, dd] = String(day).split("-").map(Number);
  if (!y || !m || !dd || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const midnightUtc = Date.UTC(y, m - 1, dd);
  const jd0 = midnightUtc / 86400000 + 2440587.5;
  // تقريب أول عند الظهر ثم تحسين بموضع الشمس وقت الفجر نفسه
  let hours = 5 - lng / 15;
  for (let i = 0; i < 2; i += 1) {
    const { declination, equation } = sunPosition(jd0 + hours / 24);
    const noon = 12 - lng / 15 - equation;
    const cosH = (-Math.sin(FAJR_ANGLE * DEG) - Math.sin(declination * DEG) * Math.sin(lat * DEG))
      / (Math.cos(declination * DEG) * Math.cos(lat * DEG));
    if (cosH < -1 || cosH > 1) return null;
    hours = noon - Math.acos(cosH) / DEG / 15;
  }
  return new Date(midnightUtc + Math.round(hours * 60) * 60000);
}

module.exports = { fajrTime, DEFAULT_LOCATION, FAJR_ANGLE };
