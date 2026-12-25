// حد بسيط لطلبات الزوار (في الذاكرة)
const buckets = new Map();
function overLimit(key, max, windowMs, now = Date.now()) {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  bucket.count += 1;
  return bucket.count > max;
}
setInterval(() => {
  const now = Date.now();
  buckets.forEach((bucket, key) => { if (bucket.resetAt <= now) buckets.delete(key); });
}, 10 * 60 * 1000).unref();

module.exports = { overLimit, resetLimits: () => buckets.clear() };
