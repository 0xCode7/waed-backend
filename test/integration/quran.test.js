// المصحف: موضع القراءة لكل مستخدم — بيانات وهمية فقط
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

const ctx = {};
before(async () => {
  await h.start();
  await h.createUser({ name: "معلم المصحف", phone: "01100000901", role: "teacher" });
  await h.createUser({ name: "ولي أمر المصحف", phone: "01200000901", role: "parent" });
  ctx.T = (await h.login("01100000901")).token;
  ctx.P = (await h.login("01200000901")).token;
});

test("position requires login", async () => {
  assert.equal((await h.api("GET", "/quran/position")).status, 401);
  assert.equal((await h.api("PUT", "/quran/position", { body: { page: 3 } })).status, 401);
});

test("empty position is null, then saved and read back", async () => {
  const empty = await h.api("GET", "/quran/position", { token: ctx.T });
  assert.equal(empty.status, 200);
  assert.equal(empty.json.data, null);
  const saved = await h.api("PUT", "/quran/position", { token: ctx.T, body: { page: 582, surah: 78, ayah: 31 } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.deepEqual([saved.json.data.page, saved.json.data.surah, saved.json.data.ayah], [582, 78, 31]);
  const pageOnly = await h.api("PUT", "/quran/position", { token: ctx.T, body: { page: 10 } });
  assert.deepEqual([pageOnly.json.data.page, pageOnly.json.data.surah, pageOnly.json.data.ayah], [10, null, null]);
});

test("strict validation", async () => {
  const bad = [
    { page: 0 }, { page: 605 }, { page: "5" }, { page: 2.5 }, {},
    { page: 1, surah: 115 }, { page: 1, surah: 1, ayah: 8 }, { page: 1, ayah: 3 }, { page: 1, surah: 108, ayah: 0 },
    { page: { $gt: 1 } },
  ];
  for (const body of bad) {
    const res = await h.api("PUT", "/quran/position", { token: ctx.T, body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
});

test("positions are isolated per user", async () => {
  await h.api("PUT", "/quran/position", { token: ctx.T, body: { page: 50 } });
  await h.api("PUT", "/quran/position", { token: ctx.P, body: { page: 604, surah: 114, ayah: 6 } });
  assert.equal((await h.api("GET", "/quran/position", { token: ctx.T })).json.data.page, 50);
  assert.equal((await h.api("GET", "/quran/position", { token: ctx.P })).json.data.page, 604);
});
