// إيقاظ تطبيق أندرويد عبر Firebase: خادم Google وهمي داخل الاختبار، ومفتاح مولّد للاختبار فقط
const crypto = require("crypto");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const h = require("../support/testServer");
const DeviceToken = require("../../models/deviceTokenModel");
const fcm = require("../../utils/fcm");

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const PUSH = `demo:${"a".repeat(40)}`;
const realFetch = globalThis.fetch;
const google = { tokens: 0, sent: [], reply: null };
const api = (method, p, token, body) => h.api(method, p, { token, body });
const device = (method, p, token, body) => realFetch(`http://127.0.0.1:${h.port()}/api/push/device${p}`, { method, headers: { "X-Device-Token": token, "Content-Type": "application/json", "X-Forwarded-For": "10.250.0.9" }, body: body && JSON.stringify(body) });
const ctx = {};
const settle = async (count) => { for (let i = 0; i < 40 && google.sent.length < count; i += 1) await new Promise((r) => setTimeout(r, 25)); await new Promise((r) => setTimeout(r, 100)); };

before(async () => {
  await h.start();
  globalThis.fetch = async (url, options) => {
    const target = String(url);
    if (target === "https://oauth2.googleapis.com/token") {
      const claims = jwt.verify(options.body.get("assertion"), publicKey, { algorithms: ["RS256"], audience: target, issuer: "push@demo.iam.gserviceaccount.com" });
      assert.equal(claims.scope, "https://www.googleapis.com/auth/firebase.messaging");
      google.tokens += 1;
      return Response.json({ access_token: "access", expires_in: 3600 });
    }
    if (target.startsWith("https://fcm.googleapis.com/")) {
      assert.equal(target, "https://fcm.googleapis.com/v1/projects/demo/messages:send");
      assert.equal(options.headers.Authorization, "Bearer access");
      google.sent.push(options.body);
      return google.reply || Response.json({ name: "x" });
    }
    return realFetch(url, options);
  };
  await h.createUser({ name: "مدير", phone: "01000000081", role: "admin" });
  const teacher = await h.createUser({ name: "معلم الإشعار", phone: "01100000081", role: "teacher" });
  ctx.A = (await h.login("01000000081")).token;
  ctx.T = (await h.login("01100000081")).token;
  ctx.room = (await api("POST", "/chat/direct", ctx.A, { userId: String(teacher._id) })).json.data.id;
  ctx.device = (await api("POST", "/push/device", ctx.T)).json.data.token;
});
after(async () => { globalThis.fetch = realFetch; delete process.env.FCM_SERVICE_ACCOUNT_B64; await h.stop(); });
const send = (text) => api("POST", `/chat/conversations/${ctx.room}/messages`, ctx.A, { text });

test("a phone address needs a valid device token and moves with the account", async () => {
  assert.equal((await device("PUT", "/push-token", "x".repeat(43), { token: PUSH })).status, 401);
  for (const token of [undefined, "short", { $ne: 1 }, "has spaces ".repeat(5)]) assert.equal((await device("PUT", "/push-token", ctx.device, { token })).status, 400);
  const other = (await api("POST", "/push/device", ctx.A)).json.data.token;
  assert.equal((await device("PUT", "/push-token", other, { token: PUSH })).status, 200);
  assert.equal((await device("PUT", "/push-token", ctx.device, { token: PUSH })).status, 200);
  assert.equal(await DeviceToken.countDocuments({ pushToken: PUSH }), 1, "one owner per phone");
});

test("without a key nothing is sent; with a key a wake-up without names or text goes out", async () => {
  assert.equal(fcm.configured(), false);
  assert.equal((await send("قبل المفتاح")).status, 201);
  await settle(1);
  assert.equal(google.sent.length, 0);
  process.env.FCM_SERVICE_ACCOUNT_B64 = Buffer.from(JSON.stringify({ project_id: "demo", client_email: "push@demo.iam.gserviceaccount.com", private_key: privateKey })).toString("base64");
  assert.equal((await send("نص خاص جدًا")).status, 201);
  await settle(1);
  assert.equal(google.sent.length, 1);
  assert.deepEqual(JSON.parse(google.sent[0]), { message: { token: PUSH, data: { type: "inbox" }, android: { priority: "HIGH", ttl: "86400s", collapse_key: "inbox" } } });
  assert.equal((await send("ثانية")).status, 201);
  await settle(2);
  assert.equal(google.tokens, 1, "access token is reused");
});

test("muted chats do not wake the phone, and a dead address is forgotten", async () => {
  const count = google.sent.length;
  await api("PATCH", `/chat/conversations/${ctx.room}/mute`, ctx.T, { duration: "hour" });
  await send("مكتومة");
  await settle(count + 1);
  assert.equal(google.sent.length, count);
  await api("PATCH", `/chat/conversations/${ctx.room}/mute`, ctx.T, { duration: "off" });
  google.reply = Response.json({ error: { code: 404, details: [{ errorCode: "UNREGISTERED" }] } }, { status: 404 });
  assert.equal((await send("جهاز محذوف")).status, 201);
  await settle(count + 1);
  assert.equal(await DeviceToken.countDocuments({ pushToken: PUSH }), 0);
  assert.equal(await DeviceToken.countDocuments({}), 2, "the device itself stays");
});
