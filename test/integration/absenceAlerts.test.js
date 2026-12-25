// رسايل الغياب المتدرجة لولي الأمر + ملخص للإدارة والمشرف عند إنهاء الجلسة
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const Notification = require("../../models/notificationModel");
const { today, addDays } = require("../../utils/dates");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

const ctx = {};
const api = (method, path, token, body) => h.api(method, path, { token, body });

async function sessionWith(date, attendance) {
  const opened = await api("POST", "/sessions", ctx.T1, { halaqa: String(ctx.halaqa._id), date });
  assert.ok([200, 201].includes(opened.status), JSON.stringify(opened.json));
  const id = opened.json.data._id;
  const res = await api("PUT", `/sessions/${id}/attendance`, ctx.T1, {
    records: [{ student: String(ctx.a._id), attendance }, { student: String(ctx.b._id), attendance: "present" }],
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const done = await api("PATCH", `/sessions/${id}`, ctx.T1, { status: "completed" });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  return id;
}

before(async () => {
  await h.start();
  const t1 = await h.createUser({ name: "معلم الغياب", phone: "01100000401", role: "teacher" });
  const p1 = await h.createUser({ name: "ولي أمر الغياب", phone: "01200000401", role: "parent" });
  const s1 = await h.createUser({ name: "مشرف الغياب", phone: "01100000402", role: "supervisor" });
  const ad = await h.createUser({ name: "إدارة الغياب", phone: "01100000403", role: "admin" });
  const halaqa = await Halaqa.create({ name: "حلقة الغياب", teacher: t1._id, supervisor: s1._id, days: [0, 1, 2, 3, 4, 5, 6], startTime: "16:00" });
  const a = await Student.create({ fullName: "طالب غايب", age: 9, gender: "male", parent: p1._id, halaqa: halaqa._id });
  const b = await Student.create({ fullName: "طالب حاضر", age: 9, gender: "male", parent: p1._id, halaqa: halaqa._id });
  Object.assign(ctx, { halaqa, a, b, p1, s1, ad });
  ctx.T1 = (await h.login("01100000401")).token;
});

describe("absence alerts", () => {
  test("first absence: gentle message to the parent, summary to admin and supervisor", async () => {
    const id = await sessionWith(addDays(today(), -2), "absent");
    const parent = await Notification.findOne({ user: ctx.p1._id, key: `absence:${id}:${ctx.a._id}` }).lean();
    assert.ok(parent, "parent got the absence message");
    assert.match(parent.title, /افتقدنا طالب/);
    for (const user of [ctx.ad._id, ctx.s1._id]) {
      const summary = await Notification.findOne({ user, key: `absence_summary:${id}` }).lean();
      assert.ok(summary, "staff got the summary");
      assert.doesNotMatch(summary.title, /⚠️/);
    }
  });

  test("second absence in a row: consecutive message and flagged summary", async () => {
    const id = await sessionWith(today(), "absent");
    const parent = await Notification.findOne({ user: ctx.p1._id, key: `absence:${id}:${ctx.a._id}` }).lean();
    assert.match(parent.title, /حلقتين ورا بعض/);
    const summary = await Notification.findOne({ user: ctx.ad._id, key: `absence_summary:${id}` }).lean();
    assert.match(summary.title, /⚠️/);
    assert.match(summary.body, /غياب متتالي/);
  });
});
