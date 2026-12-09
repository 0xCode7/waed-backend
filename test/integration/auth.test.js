const { test, before, after, beforeEach, describe } = require("node:test");
const assert = require("node:assert/strict");
const User = require("../../models/userModel");
const h = require("../support/testServer");

const GENERIC_LOGIN_ERROR = "رقم الهاتف أو كلمة المرور غير صحيحة";
const noInternals = (result) => {
  const text = JSON.stringify(result.json);
  assert.ok(!/Illegal|bcrypt|Mongo|Cast to|stack|at \w+ \(/i.test(text), `internal details leaked: ${text}`);
};

before(h.start);
after(h.stop);
beforeEach(() => h.resetLimits());

let admin;
before(async () => {
  await h.start();
  admin = await h.createUser({ name: "مدير تجريبي", phone: "01000000001", role: "admin" });
  await h.createUser({ name: "ولي أمر تجريبي", phone: "01200000001", role: "parent" });
  await h.createUser({ name: "رقم أرضي تجريبي", phone: "0223456789", role: "parent" });
});

describe("login", () => {
  test("valid login returns tokens and a public user without secrets", async () => {
    const res = await h.api("POST", "/auth/login", { body: { phone: "01000000001", password: "Password123" }, ip: h.nextIp() });
    assert.equal(res.status, 200);
    assert.ok(res.json.data.token && res.json.data.refreshToken);
    assert.equal(res.json.data.user.role, "admin");
    assert.equal(res.json.data.user.password, undefined);
    assert.equal(res.json.data.user.refreshToken, undefined);
  });

  test("wrong password and unknown phone return the same generic 401", async () => {
    const wrong = await h.api("POST", "/auth/login", { body: { phone: "01000000001", password: "nope-nope" }, ip: h.nextIp() });
    const unknown = await h.api("POST", "/auth/login", { body: { phone: "01099999999", password: "nope-nope" }, ip: h.nextIp() });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrong.json.message, GENERIC_LOGIN_ERROR);
    assert.equal(unknown.json.message, GENERIC_LOGIN_ERROR);
  });

  test("accepts supported Egyptian phone formats", async () => {
    const formats = [
      "01200000001", "+201200000001", "00201200000001", "201200000001",
      "٠١٢٠٠٠٠٠٠٠١", "۰۱۲۰۰۰۰۰۰۰۱", "012 0000 0001", "012-0000-0001", " +20 120 000 0001 ",
      "1200000001", "02 2345 6789", "+20 2 2345 6789",
    ];
    for (const phone of formats) {
      const res = await h.api("POST", "/auth/login", { body: { phone, password: "Password123" }, ip: h.nextIp() });
      assert.equal(res.status, 200, `format ${JSON.stringify(phone)} → ${res.status}`);
    }
  });

  test("legacy account stored in a non-normalized form can still log in", async () => {
    await User.collection.insertOne({
      name: "حساب قديم", role: "parent", phone: "+20 111 000 0002", active: true,
      password: (await User.findById(admin._id).select("+password")).password, // نفس hash كلمة Password123
      mustChangePassword: false, createdAt: new Date(), updatedAt: new Date(),
    });
    const res = await h.api("POST", "/auth/login", { body: { phone: "+20 111 000 0002", password: "Password123" }, ip: h.nextIp() });
    assert.equal(res.status, 200);
  });
});

describe("input validation & NoSQL injection", () => {
  const bad = [
    ["operator object in phone", { phone: { $ne: null }, password: "Password123" }],
    ["regex operator in phone", { phone: { $regex: "^01" }, password: "Password123" }],
    ["operator object in password", { phone: "01000000001", password: { $ne: 1 } }],
    ["array phone", { phone: ["01000000001"], password: "Password123" }],
    ["null phone", { phone: null, password: "Password123" }],
    ["number password", { phone: "01000000001", password: 12345678 }],
    ["missing fields", {}],
    ["oversized phone", { phone: "0".repeat(5000), password: "Password123" }],
    ["oversized password", { phone: "01000000001", password: "x".repeat(10000) }],
  ];
  for (const [name, body] of bad) {
    test(`rejects ${name} with 400 and no internals`, async () => {
      const res = await h.api("POST", "/auth/login", { body, ip: h.nextIp() });
      assert.equal(res.status, 400, `${name} → ${res.status}`);
      assert.equal(res.json.data, undefined);
      noInternals(res);
    });
  }

  test("the proven exploit ({phone:{$ne:null}} + valid password) no longer logs in", async () => {
    const res = await h.api("POST", "/auth/login", { body: { phone: { $ne: null }, password: "Password123" }, ip: h.nextIp() });
    assert.notEqual(res.status, 200);
    assert.equal(res.json.data, undefined);
  });

  test("operator keys anywhere in a request body are rejected", async () => {
    const { token } = await h.login("01000000001");
    const res = await h.api("POST", "/students", {
      token,
      body: { fullName: "اختبار", age: 8, gender: "male", parent: { $ne: null } },
    });
    assert.equal(res.status, 400);
    const dotted = await h.api("PATCH", `/users/${admin._id}`, { token, body: { "name.first": "x" } });
    assert.equal(dotted.status, 400);
  });

  test("invalid ObjectId in body is rejected (no operator injection through ids)", async () => {
    const { token } = await h.login("01000000001");
    const res = await h.api("POST", "/students", {
      token,
      body: { fullName: "طالب اختبار المعرف", age: 8, gender: "male", parent: "not-an-id" },
    });
    assert.equal(res.status, 400);
  });

  test("malformed JSON returns a safe 400", async () => {
    const res = await h.api("POST", "/auth/login", { rawBody: "{\"phone\": ", ip: h.nextIp() });
    assert.equal(res.status, 400);
    noInternals(res);
  });

  test("refresh-token rejects non-string and garbage tokens with 401", async () => {
    for (const refreshToken of [{ $ne: null }, ["x"], "garbage", null]) {
      const res = await h.api("POST", "/auth/refresh-token", { body: { refreshToken }, ip: h.nextIp() });
      assert.ok([400, 401].includes(res.status), `refresh ${JSON.stringify(refreshToken)} → ${res.status}`);
      noInternals(res);
    }
  });

  test("change-password rejects non-string values", async () => {
    const { token } = await h.login("01000000001");
    const res = await h.api("PATCH", "/auth/change-password", { token, body: { currentPassword: { $ne: 1 }, newPassword: "NewPassword1" } });
    assert.equal(res.status, 400);
  });
});

describe("rate limiting", () => {
  test("blocks the 6th failed attempt for the same account from the same IP with 429 + Retry-After", async () => {
    const ip = h.nextIp();
    for (let i = 0; i < 5; i += 1) {
      const res = await h.api("POST", "/auth/login", { body: { phone: "01200000001", password: `wrong-${i}` }, ip });
      assert.equal(res.status, 401);
    }
    const blocked = await h.api("POST", "/auth/login", { body: { phone: "01200000001", password: "Password123" }, ip });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);
    assert.match(blocked.json.message, /محاولات/);
  });

  test("an attacker cannot lock the victim out from another network", async () => {
    const attacker = h.nextIp();
    for (let i = 0; i < 8; i += 1) {
      await h.api("POST", "/auth/login", { body: { phone: "01200000001", password: `wrong-${i}` }, ip: attacker });
    }
    const victim = await h.api("POST", "/auth/login", { body: { phone: "01200000001", password: "Password123" }, ip: h.nextIp() });
    assert.equal(victim.status, 200);
  });

  test("other users on the same (shared) network are not blocked by one user's mistakes", async () => {
    const shared = h.nextIp();
    for (let i = 0; i < 5; i += 1) {
      await h.api("POST", "/auth/login", { body: { phone: "01200000001", password: `wrong-${i}` }, ip: shared });
    }
    const other = await h.api("POST", "/auth/login", { body: { phone: "01000000001", password: "Password123" }, ip: shared });
    assert.equal(other.status, 200);
  });

  test("per-IP limit stops spraying many accounts from one address", async () => {
    const ip = h.nextIp();
    let last;
    for (let i = 0; i < 31; i += 1) {
      last = await h.api("POST", "/auth/login", { body: { phone: `0101000${String(i).padStart(4, "0")}`, password: "wrong-pass" }, ip });
    }
    assert.equal(last.status, 429);
  });

  test("rate-limit response does not reveal whether the account exists", async () => {
    const ip1 = h.nextIp();
    const ip2 = h.nextIp();
    let existing;
    let missing;
    for (let i = 0; i < 6; i += 1) {
      existing = await h.api("POST", "/auth/login", { body: { phone: "01200000001", password: "wrong" }, ip: ip1 });
      missing = await h.api("POST", "/auth/login", { body: { phone: "01288888888", password: "wrong" }, ip: ip2 });
    }
    assert.equal(existing.status, 429);
    assert.equal(missing.status, 429);
    assert.equal(existing.json.message, missing.json.message);
  });
});

describe("disabled accounts", () => {
  test("disabled user cannot log in and an existing token stops working immediately", async () => {
    const user = await h.createUser({ name: "معلم سيوقف", phone: "01100000009", role: "teacher" });
    const { token } = await h.login("01100000009");
    await User.updateOne({ _id: user._id }, { active: false });
    const me = await h.api("GET", "/auth/me", { token });
    assert.equal(me.status, 401);
    const again = await h.api("POST", "/auth/login", { body: { phone: "01100000009", password: "Password123" }, ip: h.nextIp() });
    assert.equal(again.status, 403);
  });
});

describe("sessions", () => {
  test("refresh rotates the token and the old refresh token is rejected", async () => {
    await h.createUser({ name: "مستخدم التجديد", phone: "01200000003", role: "parent" });
    const first = await h.login("01200000003");
    const refreshed = await h.api("POST", "/auth/refresh-token", { body: { refreshToken: first.refreshToken } });
    assert.equal(refreshed.status, 200);
    assert.ok(refreshed.json.data.token);
    const reuse = await h.api("POST", "/auth/refresh-token", { body: { refreshToken: first.refreshToken } });
    assert.equal(reuse.status, 401);
    const me = await h.api("GET", "/auth/me", { token: refreshed.json.data.token });
    assert.equal(me.status, 200);
  });

  test("concurrent sessions: a second login keeps the first access token but replaces its refresh token", async () => {
    await h.createUser({ name: "مستخدم جهازين", phone: "01200000008", role: "parent" });
    const deviceA = await h.login("01200000008");
    // الـrefresh tokens مختلفة دائمًا (jti عشوائي) حتى لو صدرت في نفس الثانية
    const deviceB = await h.login("01200000008");
    assert.notEqual(deviceA.refreshToken, deviceB.refreshToken);
    assert.equal((await h.api("GET", "/auth/me", { token: deviceA.token })).status, 200, "device A access token still valid");
    assert.equal((await h.api("POST", "/auth/refresh-token", { body: { refreshToken: deviceA.refreshToken } })).status, 401,
      "single refresh token per user: device A must log in again when its access token expires");
    assert.equal((await h.api("POST", "/auth/refresh-token", { body: { refreshToken: deviceB.refreshToken } })).status, 200);
  });

  test("logout revokes the refresh token", async () => {
    await h.createUser({ name: "مستخدم الخروج", phone: "01200000004", role: "parent" });
    const session = await h.login("01200000004");
    await h.api("POST", "/auth/logout", { token: session.token });
    const res = await h.api("POST", "/auth/refresh-token", { body: { refreshToken: session.refreshToken } });
    assert.equal(res.status, 401);
  });

  test("changing password revokes other sessions and keeps the current device signed in", async () => {
    await h.createUser({ name: "مستخدم التغيير", phone: "01200000005", role: "parent" });
    const deviceA = await h.login("01200000005");
    const deviceB = await h.login("01200000005");
    const wrong = await h.api("PATCH", "/auth/change-password", {
      token: deviceB.token, body: { currentPassword: "bad-current", newPassword: "NewPassword1" },
    });
    assert.equal(wrong.status, 400, "wrong current password must not look like an expired session (401)");
    const short = await h.api("PATCH", "/auth/change-password", {
      token: deviceB.token, body: { currentPassword: "Password123", newPassword: "short" },
    });
    assert.equal(short.status, 400);
    const ok = await h.api("PATCH", "/auth/change-password", {
      token: deviceB.token, body: { currentPassword: "Password123", newPassword: "NewPassword1" },
    });
    assert.equal(ok.status, 200);
    assert.equal((await h.api("GET", "/auth/me", { token: deviceA.token })).status, 401);
    assert.equal((await h.api("GET", "/auth/me", { token: ok.json.data.token })).status, 200);
  });
});

describe("temporary password enforcement & parent password reset", () => {
  test("accounts created by admin must change the temporary password before using the system", async () => {
    const adminSession = await h.login("01000000001");
    const created = await h.api("POST", "/users", {
      token: adminSession.token, body: { name: "معلم جديد", phone: "+20 110 000 0010", gender: "male", role: "teacher" },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.data.phone, "01100000010");
    assert.equal(created.json.data.passwordChangeRequired, true);
    const temp = created.json.credentials.temporaryPassword;

    const session = await h.login("01100000010", temp);
    assert.equal(session.user.passwordChangeRequired, true);
    const blocked = await h.api("GET", "/halaqas", { token: session.token });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.code, "PASSWORD_CHANGE_REQUIRED");
    assert.equal((await h.api("GET", "/auth/me", { token: session.token })).status, 200);

    const changed = await h.api("PATCH", "/auth/change-password", {
      token: session.token, body: { currentPassword: temp, newPassword: "TeacherPass1" },
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.json.data.user.passwordChangeRequired, false);
    assert.equal((await h.api("GET", "/halaqas", { token: changed.json.data.token })).status, 200);
  });

  test("a temporary-password session cannot bypass the change through any protected API", async () => {
    const adminSession = await h.login("01000000001");
    const created = await h.api("POST", "/users", {
      token: adminSession.token, body: { name: "مدير مؤقت", phone: "01000000011", role: "admin" },
    });
    const temp = created.json.credentials.temporaryPassword;
    const session = await h.login("01000000011", temp);
    const someId = String(admin._id);
    const attempts = [
      ["GET", "/users"], ["POST", "/users", { name: "x x x", phone: "01100000099", role: "teacher" }],
      ["PATCH", `/users/${someId}`, { name: "تعديل" }], ["PATCH", `/users/${someId}/reset-password`],
      ["GET", "/students"], ["POST", "/students", { fullName: "س س س", age: 8, gender: "male", parentPhone: "01200000099", parentName: "و و و" }],
      ["GET", "/halaqas"], ["GET", "/reports"], ["GET", "/parent/dashboard"],
      ["GET", "/admin/overview"], ["GET", "/admin/system"], ["GET", "/admin/subscriptions"],
    ];
    for (const [method, path, body] of attempts) {
      const res = await h.api(method, path, { token: session.token, body });
      assert.equal(res.status, 403, `${method} ${path} → ${res.status}`);
      assert.equal(res.json.code, "PASSWORD_CHANGE_REQUIRED");
    }
    // تجديد الجلسة لا يرفع القيد
    const refreshed = await h.api("POST", "/auth/refresh-token", { body: { refreshToken: session.refreshToken } });
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.json.data.user.passwordChangeRequired, true);
    assert.equal((await h.api("GET", "/users", { token: refreshed.json.data.token })).status, 403);
  });

  test("legacy accounts with the old optional flag are not forced (no bulk state change)", async () => {
    await User.collection.insertOne({
      name: "ولي أمر قديم", role: "parent", phone: "01200000006", active: true, mustChangePassword: true,
      password: (await User.findById(admin._id).select("+password")).password,
      createdAt: new Date(), updatedAt: new Date(),
    });
    const session = await h.login("01200000006");
    assert.equal(session.user.passwordChangeRequired, false);
    assert.equal((await h.api("GET", "/parent/dashboard", { token: session.token })).status, 200);
  });

  test("admin resets a parent password: one-time temp password, hashed at rest, old sessions revoked", async () => {
    const parent = await h.createUser({ name: "ولي أمر نسي", phone: "01200000007", role: "parent" });
    const old = await h.login("01200000007");
    const adminSession = await h.login("01000000001");

    const reset = await h.api("PATCH", `/users/${parent._id}/reset-password`, { token: adminSession.token });
    assert.equal(reset.status, 200);
    const temp = reset.json.data.temporaryPassword;
    assert.ok(temp.length >= 12);

    const stored = await User.findById(parent._id).select("+password +refreshToken");
    assert.notEqual(stored.password, temp);
    assert.match(stored.password, /^\$2[aby]\$/);
    assert.equal(stored.refreshToken, undefined);

    assert.equal((await h.api("GET", "/parent/dashboard", { token: old.token })).status, 401, "old access token revoked");
    assert.equal((await h.api("POST", "/auth/refresh-token", { body: { refreshToken: old.refreshToken } })).status, 401, "old refresh token revoked");
    const oldPassword = await h.api("POST", "/auth/login", { body: { phone: "01200000007", password: "Password123" }, ip: h.nextIp() });
    assert.equal(oldPassword.status, 401);

    const fresh = await h.login("01200000007", temp);
    assert.equal(fresh.user.passwordChangeRequired, true);
    assert.equal((await h.api("GET", "/parent/dashboard", { token: fresh.token })).status, 403);

    const reread = await h.api("GET", `/users/${parent._id}`, { token: adminSession.token });
    assert.equal(JSON.stringify(reread.json).includes(temp), false, "temp password is never shown again");
  });

  test("admin cannot reset own password through reset endpoint; non-admins cannot reset at all", async () => {
    const adminSession = await h.login("01000000001");
    const self = await h.api("PATCH", `/users/${admin._id}/reset-password`, { token: adminSession.token });
    assert.equal(self.status, 400);
    const parentSession = await h.login("01200000001");
    const other = await h.api("PATCH", `/users/${admin._id}/reset-password`, { token: parentSession.token });
    assert.equal(other.status, 403);
  });
});

describe("safe responses", () => {
  test("security headers are set and X-Powered-By is hidden", async () => {
    const res = await h.api("GET", "/health");
    assert.equal(res.headers.get("x-powered-by"), null);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
  });

  test("unknown routes return a generic Arabic 404 without echoing the path", async () => {
    const res = await h.api("GET", "/does-not-exist/<script>");
    assert.equal(res.status, 404);
    assert.equal(JSON.stringify(res.json).includes("script"), false);
  });
});
