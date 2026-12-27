// يُشغَّل أثناء النشر: ينقل إعدادات WAED Live وكود استعادة كلمة المرور من GitHub Secrets إلى config/.env على الخادم.
// - يلمس أسطر الميزة فقط، ولا يطبع أي قيمة. نسخة احتياطية قبل أي تعديل.
// - القيم غير مكتملة أو المفاتيح مرفوضة = لا تعديل، ويكمل النشر بشكل طبيعي.
// - LIVE_AUDIENCE من ملف النشر: all = لكل المستخدمين، trial = لحسابات LIVE_TRIAL_USERS الموجودة على الخادم فقط.
const fs = require('fs');
const path = require('path');

const KEYS = ['LIVEKIT_URL', 'LIVEKIT_PUBLIC_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVE_AUDIENCE'];

// يرجع القيم الجاهزة أو null لو ناقصة/غير صحيحة
function valuesFrom(env) {
  const get = (k) => String(env[k] || '').trim();
  const host = get('LIVEKIT_URL').replace(/^(wss?|https?):\/\//, '').replace(/\/+$/, '');
  const audience = get('LIVE_AUDIENCE');
  const key = get('LIVEKIT_API_KEY'); const secret = get('LIVEKIT_API_SECRET');
  if (!/^[a-z0-9.-]+$/i.test(host) || ![key, secret].every((v) => /^[\w+/=-]+$/.test(v)) || !['all', 'trial'].includes(audience)) return null;
  return { LIVEKIT_URL: `https://${host}`, LIVEKIT_PUBLIC_URL: `wss://${host}`, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret, LIVE_AUDIENCE: audience };
}

function merge(text, values) {
  const kept = text.split('\n').filter((l) => !KEYS.some((k) => l.startsWith(`${k}=`)));
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
  return `${[...kept, ...KEYS.map((k) => `${k}=${values[k]}`)].join('\n')}\n`;
}

async function verify(v) {
  const { RoomServiceClient } = require('livekit-server-sdk');
  await Promise.race([
    new RoomServiceClient(v.LIVEKIT_URL, v.LIVEKIT_API_KEY, v.LIVEKIT_API_SECRET).listRooms(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 15000).unref()),
  ]);
}

async function apply({ env = process.env, file = path.join(__dirname, '../config/.env'), check = verify } = {}) {
  if (!['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET'].some((k) => env[k])) return 'skipped';
  const values = valuesFrom(env);
  if (!values) return 'incomplete';
  const before = fs.readFileSync(file, 'utf8');
  const after = merge(before, values);
  if (after === before) return 'unchanged';
  try { await check(values); } catch { return 'rejected'; }
  fs.writeFileSync(`${file}.before-live.env`, before, { mode: 0o600 }); // ينتهي بـ.env ← متجاهل في git
  fs.writeFileSync(file, after); // يحافظ على مالك الملف وصلاحياته
  return 'updated';
}

// كود استعادة كلمة المرور: سطر واحد مستقل عن WAED Live. غير موجود أو قصير = لا تعديل
function applyResetCode({ env = process.env, file = path.join(__dirname, '../config/.env') } = {}) {
  const { digits, MIN_DIGITS } = require('../utils/resetCode');
  if (!env.PASSWORD_RESET_CODE) return 'skipped';
  const code = digits(env.PASSWORD_RESET_CODE);
  if (code.length < MIN_DIGITS) return 'too short';
  const before = fs.readFileSync(file, 'utf8');
  const lines = before.split('\n').filter((l) => !l.startsWith('PASSWORD_RESET_CODE='));
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  const after = `${[...lines, `PASSWORD_RESET_CODE=${code}`].join('\n')}\n`;
  if (after === before) return 'unchanged';
  fs.writeFileSync(`${file}.before-reset.env`, before, { mode: 0o600 });
  fs.writeFileSync(file, after);
  return 'updated';
}

module.exports = { apply, applyResetCode, valuesFrom, merge };
if (require.main === module) {
  try { console.log(`[reset-code] ${applyResetCode()}`); } catch (e) { console.log(`[reset-code] failed: ${e.code || 'error'}`); }
  apply().then((r) => { console.log(`[live-env] ${r}`); process.exit(0); })
    .catch((e) => { console.log(`[live-env] failed: ${e.code || 'error'}`); process.exit(0); });
}
