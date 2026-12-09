// التحديث الفوري للمحادثات عبر Server-Sent Events (يمر عبر nginx بدون إعداد إضافي).
// في الذاكرة: مناسب لعملية واحدة (pm2 fork) — نفس افتراض rate limiter. أكثر من instance يحتاج Redis pub/sub.
const clients = new Map(); // userId → Set<res>
const MAX_STREAMS_PER_USER = 5;
const HEARTBEAT_MS = 25 * 1000;

function write(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // الاتصال مقفول — هيتشال عند close
  }
}

// validate: يُعاد فحصه مع كل نبضة — الحساب الموقوف أو الجلسة الملغاة تُقطع خلال 25 ثانية
function subscribe(req, res, validate) {
  const userId = String(req.user._id);
  res.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    // يمنع nginx من تخزين الرد مؤقتًا (proxy_buffering) فيوصل كل حدث فورًا
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();
  res.write("retry: 3000\n\n");
  write(res, "ready", { at: new Date().toISOString() });

  let set = clients.get(userId);
  if (!set) clients.set(userId, (set = new Set()));
  if (set.size >= MAX_STREAMS_PER_USER) {
    const oldest = set.values().next().value;
    set.delete(oldest);
    oldest.end();
  }
  set.add(res);

  const heartbeat = setInterval(async () => {
    if (validate && !(await validate().catch(() => false))) {
      res.end();
      return;
    }
    res.write(": ping\n\n");
  }, HEARTBEAT_MS);
  heartbeat.unref();
  req.on("close", () => {
    clearInterval(heartbeat);
    set.delete(res);
    if (!set.size) clients.delete(userId);
  });
}

function publish(userIds, event, data) {
  for (const id of new Set((userIds || []).map(String))) {
    for (const res of clients.get(id) || []) write(res, event, data);
  }
}

// إغلاق اتصالات مستخدم (مثلًا عند إيقاف حسابه)
function disconnect(userId) {
  for (const res of clients.get(String(userId)) || []) res.end();
  clients.delete(String(userId));
}

module.exports = { subscribe, publish, disconnect, _clients: clients };
