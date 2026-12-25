// خطة الطالب: الطاقم بيعدّل في نطاقه، وولي الأمر بيقرا بس، واختبارات الأجزاء بتتسجل وتتمسح
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const h = require("../support/testServer");

before(h.start);
after(h.stop);
const ctx = {};

before(async () => {
  const teacher = await h.createUser({ name: "معلم الخطة", phone: "01100000501", role: "teacher" });
  await h.createUser({ name: "معلم تاني", phone: "01100000502", role: "teacher" });
  const parent = await h.createUser({ name: "ولي أمر الخطة", phone: "01200000501", role: "parent" });
  const halaqa = await Halaqa.create({ name: "حلقة الخطة", teacher: teacher._id, days: [0, 3] });
  ctx.student = await Student.create({ fullName: "طالب الخطة", age: 10, gender: "male", parent: parent._id, halaqa: halaqa._id });
  ctx.teacher = (await h.login("01100000501")).token;
  ctx.other = (await h.login("01100000502")).token;
  ctx.parent = (await h.login("01200000501")).token;
});

test("خطة فاضية بالقيم الافتراضية", async () => {
  const res = await h.api("GET", `/students/${ctx.student._id}/plan`, { token: ctx.parent });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.data.plan.exists, false);
  assert.equal(res.json.data.plan.reviewCycleDays, 14);
  assert.equal(res.json.data.projection, null);
});

test("المعلم بيحدد الهدف، وولي الأمر مايقدرش يعدّل، ومعلم تاني مايشوفش", async () => {
  const path = `/students/${ctx.student._id}/plan`;
  const body = { sessionAyahs: 10, goalJuz: 2, reviewCycleDays: 7, notes: "تركيز على التجويد" };
  assert.equal((await h.api("PUT", path, { token: ctx.parent, body })).status, 403);
  assert.equal((await h.api("GET", path, { token: ctx.other })).status, 404);
  assert.equal((await h.api("PUT", path, { token: ctx.teacher, body: { ...body, goalJuz: 40 } })).status, 400);
  const res = await h.api("PUT", path, { token: ctx.teacher, body });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.data.plan.goalJuz, 2);
  assert.equal(res.json.data.projection.goalAyahs, 416);
});

test("اختبارات الأجزاء", async () => {
  const path = `/students/${ctx.student._id}/plan/tests`;
  assert.equal((await h.api("POST", path, { token: ctx.teacher, body: { juz: 30, grade: 85 } })).status, 201);
  assert.equal((await h.api("POST", path, { token: ctx.teacher, body: { juz: 31 } })).status, 400);
  const plan = (await h.api("GET", `/students/${ctx.student._id}/plan`, { token: ctx.parent })).json.data.plan;
  assert.equal(plan.juzTests.length, 1);
  assert.equal(plan.juzTests[0].result, "pass");
  const del = await h.api("DELETE", `${path}/${plan.juzTests[0].id}`, { token: ctx.teacher });
  assert.equal(del.status, 200);
});
