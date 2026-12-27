const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

test("app preferences are stored per account, key by key", async () => {
  await h.createUser({ name: "معلم تجريبي", phone: "01000000001", role: "teacher" });
  await h.createUser({ name: "طالب تجريبي", phone: "01000000002", role: "student" });
  const a = await h.login("01000000001");
  const b = await h.login("01000000002");
  const get = (token) => h.api("GET", "/auth/me/preferences", { token });
  const put = (token, items) => h.api("PUT", "/auth/me/preferences", { token, body: { items } });

  assert.equal((await get()).status, 401);
  assert.equal((await put(undefined, { theme: "dark" })).status, 401);
  assert.deepEqual((await get(a.token)).json.data.items, {});

  const marks = [{ surah: 18, ayah: 10, name: "المراجعة", page: 294 }];
  assert.equal((await put(a.token, { x: { $gt: "" } })).status, 400);
  const saved = await put(a.token, { "quran-marks": marks, theme: "dark" });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.data.items["quran-marks"].value, marks);
  // تحديث مفتاح لا يمس غيره، والقيم الفارغة قيم صحيحة
  await Promise.all([put(a.token, { theme: "light" }), put(a.token, { "tasbeeh-goal": 0 }), put(a.token, { "adhkar-favs": [] })]);
  const items = (await get(a.token)).json.data.items;
  assert.deepEqual(items["quran-marks"].value, marks);
  assert.equal(items.theme.value, "light");
  assert.equal(items["tasbeeh-goal"].value, 0);
  assert.deepEqual(items["adhkar-favs"].value, []);
  assert.ok(items.theme.at >= items["quran-marks"].at);
  assert.deepEqual((await get(b.token)).json.data.items, {});
});

test("two devices saving for the first time together both succeed", async () => {
  await h.createUser({ name: "ولي أمر", phone: "01000000003", role: "parent" });
  const { token } = await h.login("01000000003");
  const saves = await Promise.all(["one", "two", "three", "four"].map((key) => h.api("PUT", "/auth/me/preferences", { token, body: { items: { [key]: 1 } } })));
  assert.deepEqual(saves.map((x) => x.status), [200, 200, 200, 200]);
  assert.equal(Object.keys((await h.api("GET", "/auth/me/preferences", { token })).json.data.items).length, 4);
});

test("bad names and oversized preferences are rejected", async () => {
  await h.createUser({ name: "حساب تجريبي", phone: "01000000004", role: "student" });
  const { token } = await h.login("01000000004");
  const put = async (body) => (await h.api("PUT", "/auth/me/preferences", { token, body })).status;
  for (const items of [undefined, [], "x", {}, { "a.b": 1 }, { $set: 1 }, { Upper: 1 }, Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`k${i}`, 1]))]) assert.equal(await put({ items }), 400);
  assert.equal(await put({ items: { big: "س".repeat(25 * 1024) } }), 413);
  const part = "x".repeat(39 * 1024);
  for (const key of ["a", "b", "c", "d", "e"]) assert.equal(await put({ items: { [key]: part } }), 200);
  assert.equal(await put({ items: { f: part } }), 413);
});
