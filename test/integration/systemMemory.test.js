// مؤشر الذاكرة يقارن بالحد الأقصى الفعلي، لا بالمساحة المحجوزة حاليًا
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

test("حالة النظام ترجع الحد الأقصى للذاكرة", async () => {
  await h.createUser({ name: "مدير تجريبي", phone: "01000000091", role: "admin" });
  const { token } = await h.login("01000000091");
  const res = await h.api("GET", "/admin/system", { token });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const { heapUsedMb, heapTotalMb, heapLimitMb } = res.json.data.memory;
  assert.ok(heapUsedMb > 0 && heapLimitMb > heapTotalMb);
});
