// Rate limiting بسيط في الذاكرة لمحاولات الدخول ووظائف المصادقة الحساسة.
// مناسب لعملية واحدة (pm2 fork). لو اتشغل أكتر من instance لازم مخزن مشترك (Redis) — موثق في PHASE_00_HANDOVER.md.

const minutes = (value, fallback) => {
  const number = Number(value);
  return (Number.isFinite(number) && number > 0 ? number : fallback) * 60 * 1000;
};
const count = (value, fallback) => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
};

// القيم قابلة للتخصيص من متغيرات البيئة
const config = () => ({
  windowMs: minutes(process.env.LOGIN_RATE_WINDOW_MINUTES, 15),
  // محاولات فاشلة لنفس الحساب من نفس العنوان — يمنع التخمين دون قفل الحساب على باقي الأجهزة
  maxPerAccount: count(process.env.LOGIN_MAX_FAILS_PER_ACCOUNT, 5),
  // محاولات فاشلة من نفس العنوان لكل الحسابات — مرتفع علشان شبكة المركز المشتركة
  maxPerIp: count(process.env.LOGIN_MAX_FAILS_PER_IP, 30),
  // طلبات تجديد الجلسة من نفس العنوان
  maxRefreshPerIp: count(process.env.REFRESH_MAX_PER_IP, 60),
  // حد أعلى لعدد العدادات في الذاكرة (حماية من استهلاك الذاكرة)
  maxKeys: count(process.env.RATE_LIMIT_MAX_KEYS, 50000),
});

const buckets = new Map();

function hit(key, windowMs, now = Date.now()) {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (!bucket && buckets.size >= config().maxKeys) {
      // Map يحتفظ بترتيب الإضافة: نحذف الأقدم أولًا
      buckets.delete(buckets.keys().next().value);
    }
    const fresh = { count: 1, resetAt: now + windowMs };
    buckets.delete(key);
    buckets.set(key, fresh);
    return fresh;
  }
  bucket.count += 1;
  return bucket;
}

function peek(key, now = Date.now()) {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) return null;
  return bucket;
}

// تنظيف دوري للمفاتيح المنتهية علشان الذاكرة
const sweep = setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
}, 60 * 1000);
sweep.unref();

const retryAfterSeconds = (bucket) => Math.max(1, Math.ceil((bucket.resetAt - Date.now()) / 1000));

const TOO_MANY = "محاولات كثيرة غير ناجحة. انتظر قليلًا ثم حاول مرة أخرى.";

function blocked(res, bucket) {
  const seconds = retryAfterSeconds(bucket);
  res.set("Retry-After", String(seconds));
  return res.status(429).json({ success: false, code: "RATE_LIMITED", message: TOO_MANY, retryAfter: seconds });
}

const accountKey = (ip, account) => `login:acct:${account}:${ip}`;
const ipKey = (ip) => `login:ip:${ip}`;

// قبل التحقق من كلمة المرور: هل العنوان أو (الحساب + العنوان) تجاوز الحد؟
function checkLogin(req, res, account) {
  const { maxPerAccount, maxPerIp } = config();
  const byIp = peek(ipKey(req.ip));
  if (byIp && byIp.count >= maxPerIp) return blocked(res, byIp);
  if (account) {
    const byAccount = peek(accountKey(req.ip, account));
    if (byAccount && byAccount.count >= maxPerAccount) return blocked(res, byAccount);
  }
  return null;
}

function recordLoginFailure(req, account) {
  const { windowMs } = config();
  hit(ipKey(req.ip), windowMs);
  if (account) hit(accountKey(req.ip, account), windowMs);
}

function recordLoginSuccess(req, account) {
  if (account) buckets.delete(accountKey(req.ip, account));
}

// Middleware عام لعدد الطلبات من نفس العنوان (refresh-token)
const limitRefresh = (req, res, next) => {
  const { windowMs, maxRefreshPerIp } = config();
  const bucket = hit(`refresh:ip:${req.ip}`, windowMs);
  if (bucket.count > maxRefreshPerIp) return blocked(res, bucket);
  next();
};

// محاولات خاطئة لكلمة المرور الحالية عند التغيير (لكل مستخدم)
function checkPasswordChange(req, res) {
  const bucket = peek(`pwchange:${req.user._id}`);
  if (bucket && bucket.count >= config().maxPerAccount) return blocked(res, bucket);
  return null;
}
const recordPasswordChangeFailure = (req) => hit(`pwchange:${req.user._id}`, config().windowMs);
const resetPasswordChangeFailures = (req) => buckets.delete(`pwchange:${req.user._id}`);

// أكواد الاستعادة قصيرة وتخص كل الحسابات: حد لكل عنوان، وحد عام ضيق يقفل الميزة كلها يومًا كاملًا
const RESET_WINDOW = 24 * 60 * 60 * 1000;
const RESET_MAX = { ip: 5, all: 10 };
function checkReset(req, res) {
  const byIp = peek(`reset:ip:${req.ip}`);
  if (byIp && byIp.count >= RESET_MAX.ip) return blocked(res, byIp);
  const all = peek("reset:all");
  if (all && all.count >= RESET_MAX.all) return blocked(res, all);
  return null;
}
function recordResetFailure(req) {
  hit(`reset:ip:${req.ip}`, RESET_WINDOW);
  return hit("reset:all", RESET_WINDOW).count === RESET_MAX.all; // true = قُفلت الآن
}

const resetAll = () => buckets.clear();
const size = () => buckets.size;

module.exports = {
  checkLogin,
  recordLoginFailure,
  recordLoginSuccess,
  limitRefresh,
  checkPasswordChange,
  recordPasswordChangeFailure,
  resetPasswordChangeFailures,
  checkReset,
  recordResetFailure,
  resetAll,
  size,
};
