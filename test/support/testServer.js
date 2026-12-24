// بيئة اختبار معزولة: MongoDB محلي فقط وقاعدة باسم مؤقت يبدأ بـ waed_test_.
// لا يتم تحميل config/.env هنا إطلاقًا، وأي محاولة للاتصال بقاعدة غير محلية تُرفض قبل الاتصال.
const crypto = require("crypto");

const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const TEST_URI = process.env.TEST_DATABASE_URI || "mongodb://127.0.0.1:27017";
const TEST_DB = `waed_test_${process.pid}_${crypto.randomBytes(3).toString("hex")}`;

function assertSafeTestDatabase(uri, dbName) {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to run tests with NODE_ENV=production");
  if (!/^mongodb:\/\//.test(uri)) throw new Error("Tests only run against a plain local mongodb:// URI (no +srv / Atlas)");
  const host = uri.replace(/^mongodb:\/\//, "").split(/[/?]/)[0].split("@").pop().replace(/:\d+$/, "");
  if (!ALLOWED_HOSTS.has(host)) throw new Error(`Refusing to run tests against non-local host: ${host}`);
  if (!dbName.startsWith("waed_test_")) throw new Error("Test database name must start with waed_test_");
}

assertSafeTestDatabase(TEST_URI, TEST_DB);

// إعدادات الاختبار (قيم وهمية) قبل تحميل التطبيق
Object.assign(process.env, {
  JWT_SECRET: "test-only-access-secret",
  JWT_REFRESH_SECRET: "test-only-refresh-secret",
  JWT_EXPIRES_IN: "1h",
  JWT_REFRESH_EXPIRES_IN: "1d",
  LOGIN_MAX_FAILS_PER_ACCOUNT: "5",
  LOGIN_MAX_FAILS_PER_IP: "30",
  LOGIN_RATE_WINDOW_MINUTES: "15",
  // اختبارات الجلسات القديمة لا تملأ تقييم اليوم؛ اختبار dailyEvaluation يفعّل الإلزام بنفسه
  DAILY_EVALUATION_REQUIRED: "false",
});

const mongoose = require("mongoose");
const app = require("../../app");
const User = require("../../models/userModel");
const limiter = require("../../utils/rateLimiter");

let server;
let baseUrl;
let ipCounter = 0;

// كل اختبار يقدر ياخد عنوان IP وهمي مختلف عبر X-Forwarded-For (trust proxy = loopback)
const nextIp = () => {
  ipCounter += 1;
  return `10.0.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
};

// ملاحظة: في Node 24 الـbefore hooks على مستوى الملف بتشتغل بالتوازي، مش بالترتيب.
// لذلك start() بترجع نفس الـPromise دائمًا، وكل دالة مساعدة تستنى جاهزية السيرفر قبل أي طلب.
let ready = null;
function start() {
  if (!ready) {
    ready = (async () => {
      await mongoose.connect(TEST_URI, { dbName: TEST_DB, serverSelectionTimeoutMS: 5000 });
      await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
      await new Promise((resolve) => {
        server = app.listen(0, "127.0.0.1", resolve);
      });
      baseUrl = `http://127.0.0.1:${server.address().port}/api`;
    })();
  }
  return ready;
}

async function whenReady() {
  if (!ready) throw new Error("test server not started: call before(h.start) first");
  await ready;
}

async function stop() {
  if (ready) await ready.catch(() => {});
  // اتصالات طويلة (مثل SSE) لا تمنع إيقاف السيرفر
  if (server) await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
  if (mongoose.connection.readyState === 1) {
    // حذف قاعدة الاختبار المؤقتة التي أنشأها هذا الملف فقط (اسمها مضمون يبدأ بـ waed_test_)
    assertSafeTestDatabase(TEST_URI, mongoose.connection.name);
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
}

async function api(method, path, { token, body, ip, rawBody, headers = {} } = {}) {
  await whenReady();
  const response = await fetch(baseUrl + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": ip || "10.255.255.1",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = {};
  try {
    json = await response.json();
  } catch {
    json = {};
  }
  return { status: response.status, json, headers: response.headers };
}

// إنشاء مستخدم مباشرة بكلمة مرور معروفة (بدون كلمة مؤقتة إلزامية)
async function createUser({ name, phone, role, password = "Password123", active = true, temporary = false }) {
  await whenReady();
  const user = new User({ name, phone, role, active });
  if (temporary) user.issueTemporaryPassword(password);
  else user.password = password;
  await user.save();
  return user;
}

async function login(phone, password = "Password123", ip = nextIp()) {
  const result = await api("POST", "/auth/login", { body: { phone, password }, ip });
  return result.json.data;
}

module.exports = {
  port: () => server.address().port,
  start,
  stop,
  api,
  createUser,
  login,
  nextIp,
  resetLimits: limiter.resetAll,
  assertSafeTestDatabase,
  TEST_DB,
};
