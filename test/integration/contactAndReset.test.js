const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const h = require("../support/testServer");
const { resetLimits } = require("../../utils/publicLimit");
const Notification = require("../../models/notificationModel");
const AuditLog = require("../../models/auditLogModel");

const CODES = "1111 | 2222 | 3333"; // أكواد اختبار فقط
const CODE = "2222";
before(h.start);
after(h.stop);
beforeEach(() => { h.resetLimits(); resetLimits(); process.env.PASSWORD_RESET_CODE = CODES; });

let n = 0;
const make = (role, extra = {}) => { n += 1; return h.createUser({ name: `حساب ${n}`, phone: `0101000${String(n).padStart(4, "0")}`, role, ...extra }); };
const reset = (body, ip = h.nextIp()) => h.api("POST", "/auth/reset-password", { body, ip });
const NEW = "NewPassword9";

test("reset with the server code: password changes, old sessions end, owner and admins are told", async () => {
  const admin = await make("admin");
  const user = await make("parent");
  const old = await h.login(user.phone);
  const done = await reset({ phone: user.phone, code: " ٢٢٢٢ ", newPassword: NEW });
  assert.equal(done.status, 200);
  assert.equal(done.json.data, undefined); // لا جلسة ولا بيانات في الرد
  assert.equal((await h.api("GET", "/auth/me", { token: old.token })).status, 401);
  assert.equal((await h.api("POST", "/auth/refresh-token", { body: { refreshToken: old.refreshToken } })).status, 401);
  assert.equal(await h.login(user.phone), undefined);
  assert.ok((await h.login(user.phone, NEW)).token);
  assert.ok(await Notification.exists({ user: user._id, type: "account" }));
  assert.ok(await Notification.exists({ user: admin._id, link: "/dashboard/audit" }));
  const log = await AuditLog.findOne({ action: "user.password_reset_code" }).lean();
  assert.equal(String(log.entity.id), String(user._id));
  assert.ok(!JSON.stringify(log).includes(CODE) && !JSON.stringify(log).includes(NEW));
});

test("reset clears a temporary password", async () => {
  const user = await make("student", { temporary: true });
  assert.equal((await reset({ phone: user.phone, code: CODE, newPassword: NEW })).status, 200);
  assert.equal((await h.login(user.phone, NEW)).user.passwordChangeRequired, false);
});

test("reset refuses admins, inactive and unknown accounts, and hides who exists without the code", async () => {
  const admin = await make("admin");
  const off = await make("teacher", { active: false });
  assert.equal((await reset({ phone: admin.phone, code: CODE, newPassword: NEW })).status, 403);
  assert.ok((await h.login(admin.phone)).token);
  assert.equal((await reset({ phone: off.phone, code: CODE, newPassword: NEW })).status, 403);
  assert.equal((await reset({ phone: "01099999999", code: CODE, newPassword: NEW })).status, 404);
  const known = await reset({ phone: off.phone, code: "9999", newPassword: NEW });
  const unknown = await reset({ phone: "01099999999", code: "9999", newPassword: NEW });
  assert.equal(known.status, 400);
  assert.deepEqual(known.json, unknown.json);
});

test("reset validates input and is closed without a strong server code", async () => {
  const user = await make("parent");
  for (const body of [{}, { phone: { $ne: null }, code: CODE, newPassword: NEW }, { phone: user.phone, code: { $ne: "" }, newPassword: NEW }, { phone: user.phone, code: CODE, newPassword: "short" }, { phone: user.phone, code: "", newPassword: NEW }]) assert.equal((await reset(body)).status, 400);
  for (const weak of ["", "123", "abc", "1111,22"]) {
    process.env.PASSWORD_RESET_CODE = weak;
    const closed = await reset({ phone: user.phone, code: weak || "x", newPassword: NEW });
    assert.equal(closed.status, 403);
    assert.equal(closed.json.code, "RESET_DISABLED");
  }
  delete process.env.PASSWORD_RESET_CODE;
  assert.equal((await reset({ phone: user.phone, code: "undefined", newPassword: NEW })).status, 403);
});

test("any one of the codes works alone; joined or partial codes do not", async () => {
  const user = await make("parent");
  for (const code of ["1111", "2222", "3333"]) assert.equal((await reset({ phone: user.phone, code, newPassword: NEW })).status, 200);
  for (const code of ["111122223333", "111", "1111 2222"]) assert.equal((await reset({ phone: user.phone, code, newPassword: NEW })).status, 400);
});

test("the code step checks the code and the account without changing anything", async () => {
  const check = (body, ip = h.nextIp()) => h.api("POST", "/auth/reset-password/check", { body, ip });
  const user = await make("parent");
  const admin = await make("admin");
  const ok = await check({ phone: user.phone, code: "٣٣٣٣" });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { success: true });
  assert.ok((await h.login(user.phone)).token); // كلمة المرور كما هي
  const wrong = await check({ phone: user.phone, code: "9999" });
  assert.equal(wrong.json.code, "RESET_CODE_INVALID");
  assert.deepEqual((await check({ phone: "01099999999", code: "9999" })).json, wrong.json);
  assert.equal((await check({ phone: "01099999999", code: CODE })).json.code, "RESET_ACCOUNT");
  assert.equal((await check({ phone: admin.phone, code: CODE })).status, 403);
  assert.equal((await check({ phone: { $ne: null }, code: CODE })).status, 400);
  // نفس حد المحاولات للخطوتين
  const ip = h.nextIp();
  for (let i = 0; i < 5; i += 1) await check({ phone: user.phone, code: `${i}` }, ip);
  assert.equal((await check({ phone: user.phone, code: CODE }, ip)).status, 429);
  assert.equal((await reset({ phone: user.phone, code: CODE, newPassword: NEW }, ip)).status, 429);
  process.env.PASSWORD_RESET_CODE = "";
  assert.equal((await check({ phone: user.phone, code: CODE })).json.code, "RESET_DISABLED");
});

test("guessing the code is stopped per address and across addresses", async () => {
  const admin = await make("admin");
  const user = await make("parent");
  const ip = h.nextIp();
  for (let i = 0; i < 5; i += 1) assert.equal((await reset({ phone: user.phone, code: `${i}`, newPassword: NEW }, ip)).status, 400);
  assert.equal((await reset({ phone: user.phone, code: CODE, newPassword: NEW }, ip)).status, 429);
  for (let i = 0; i < 5; i += 1) await reset({ phone: user.phone, code: `${i}`, newPassword: NEW });
  assert.equal((await reset({ phone: user.phone, code: CODE, newPassword: NEW })).status, 429);
  assert.ok((await h.login(user.phone)).token);
  assert.equal(await Notification.countDocuments({ user: admin._id, key: /^reset_locked/ }), 1);
});

const say = (body, ip = h.nextIp()) => h.api("POST", "/site/contact-messages", { body: { name: "زائر تجريبي", phone: "01012345678", message: "عايز أعرف مواعيد الحلقات", ...body }, ip });

test("a visitor message reaches the admins, who can close and reopen it", async () => {
  const admin = await make("admin");
  const teacher = await make("teacher");
  const sent = await say({ phone: "٠١٠١٢٣٤٥٦٧٨" });
  assert.equal(sent.status, 201);
  assert.ok(sent.json.data.number > 0);
  const note = await Notification.findOne({ user: admin._id, link: "/dashboard/site/messages" }).lean();
  assert.ok(note && !JSON.stringify(note).includes("01012345678"));
  assert.equal(await Notification.countDocuments({ user: teacher._id }), 0);

  // الإرسال مرتين رسالة واحدة
  assert.equal((await say({})).json.data.number, sent.json.data.number);

  const { token } = await h.login(admin.phone);
  const list = (await h.api("GET", "/site/contact-messages?status=new", { token })).json;
  assert.equal(list.total, 1);
  assert.equal(list.data[0].phone, "01012345678");
  const patch = (status) => h.api("PATCH", `/site/contact-messages/${list.data[0]._id}`, { token, body: { status } });
  assert.equal((await patch("done")).json.data.handledByName, admin.name);
  assert.equal((await h.api("GET", "/site/contact-messages?status=new", { token })).json.total, 0);
  assert.equal((await patch("new")).json.data.handledByName, null);
  assert.equal((await patch("x")).status, 400);
});

test("contact messages: permissions, validation, honeypot and limits", async () => {
  const parent = await h.login((await make("parent")).phone);
  assert.equal((await h.api("GET", "/site/contact-messages")).status, 401);
  assert.equal((await h.api("GET", "/site/contact-messages", { token: parent.token })).status, 403);
  for (const bad of [{ name: "أ" }, { phone: "123" }, { phone: { $gt: "" } }, { message: "hi" }, { message: "س".repeat(1001) }, { name: ["x"] }]) assert.equal((await say(bad)).status, 400);
  assert.equal((await say({ website: "http://spam", message: "رسالة آلية كاملة" })).json.data.number, null);
  const ip = h.nextIp();
  for (let i = 0; i < 5; i += 1) assert.equal((await say({ phone: `0111111111${i}` }, ip)).status, 201);
  assert.equal((await say({ phone: "01111111119" }, ip)).status, 429);
  for (let i = 0; i < 5; i += 1) await say({ phone: "01222222222", message: `رسالة رقم ${i}` });
  assert.equal((await say({ phone: "01222222222", message: "رسالة زيادة" })).status, 429);
});
