const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("../support/testServer");
const User = require("../../models/userModel");

before(h.start);
after(h.stop);

test("sidebar order is saved on the caller's own account only and can be reset", async () => {
  await h.createUser({ name: "مدير تجريبي", phone: "01000000001", role: "admin" });
  await h.createUser({ name: "طالب تجريبي", phone: "01000000002", role: "student" });
  const admin = await h.login("01000000001");
  const student = await h.login("01000000002");
  const put = (token, body) => h.api("PUT", "/auth/me/nav-order", { token, body });

  assert.equal((await put(undefined, { order: ["live"] })).status, 401);
  assert.deepEqual((await h.api("GET", "/auth/me", { token: admin.token })).json.data.navOrder, []);
  const saved = await put(admin.token, { order: ["live", "home"], role: "parent", permissions: ["finance"] });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.data.navOrder, ["live", "home"]);
  assert.equal(saved.json.data.role, "admin");
  assert.deepEqual(saved.json.data.permissions, []);
  assert.deepEqual((await h.api("GET", "/auth/me", { token: admin.token })).json.data.navOrder, ["live", "home"]);
  assert.deepEqual((await h.api("GET", "/auth/me", { token: student.token })).json.data.navOrder, []);

  for (const order of [undefined, "home", [1], [{ $gt: "" }], ["home", "home"], ["bad key"], Array.from({ length: 61 }, (_, i) => `k${i}`)]) {
    assert.equal((await put(student.token, { order })).status, 400);
  }
  assert.equal((await put(student.token, { order: ["quran", "home"] })).status, 200);
  assert.deepEqual((await put(admin.token, { order: [] })).json.data.navOrder, []);
  assert.equal((await User.collection.findOne({ phone: "01000000001" })).navOrder, undefined);
});
