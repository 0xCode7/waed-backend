// فارس الحلقة: اقتراح من أعلى مجموع، حد أدنى من إعداد الحلقة، تأكيد المعلم، والكارت ينزل الغرفة مع التقرير
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const Message = require("../../models/messageModel");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

const ctx = {};
const api = (method, path, token, body) => h.api(method, path, { token, body });
const portion = (surah, grade) => ({ surah, fromAyah: 1, toAyah: 5, grade });
const evaluation = (score) => ({ behavior: score, attention: score, listening: score, bag: 5 });

before(async () => {
  await h.start();
  const t1 = await h.createUser({ name: "معلم الفارس", phone: "01100000301", role: "teacher" });
  const p1 = await h.createUser({ name: "ولي أمر الفارس", phone: "01200000301", role: "parent" });
  const s1 = await h.createUser({ name: "مشرف الفارس", phone: "01100000302", role: "supervisor" });
  const halaqa = await Halaqa.create({ name: "حلقة الفارس", teacher: t1._id, supervisor: s1._id, days: [0, 1, 2, 3, 4, 5, 6], startTime: "16:00" });
  const a = await Student.create({ fullName: "طالب أول", age: 9, gender: "male", parent: p1._id, halaqa: halaqa._id });
  const b = await Student.create({ fullName: "طالب تاني", age: 9, gender: "male", parent: p1._id, halaqa: halaqa._id });
  const c = await Student.create({ fullName: "طالب غايب", age: 9, gender: "male", parent: p1._id, halaqa: halaqa._id });
  Object.assign(ctx, { halaqa, a, b, c });
  ctx.T1 = (await h.login("01100000301")).token;
  ctx.S1 = (await h.login("01100000302")).token;
  const opened = await api("POST", "/sessions", ctx.T1, { halaqa: String(halaqa._id) });
  ctx.session = opened.json.data._id;
  await api("PUT", `/sessions/${ctx.session}/attendance`, ctx.T1, {
    records: [
      { student: String(a._id), attendance: "present" },
      { student: String(b._id), attendance: "present" },
      { student: String(c._id), attendance: "absent" },
    ],
  });
  ctx.beforeRecitation = (await api("GET", `/sessions/${ctx.session}`, ctx.T1)).json.data.knight;
  for (const [student, grade, score] of [[a, "excellent", 5], [b, "good", 3]]) {
    const res = await api("PUT", `/sessions/${ctx.session}/students/${student._id}`, ctx.T1, {
      attendance: "present", memorization: portion(78, grade), arrivalTime: "16:00", evaluation: evaluation(score),
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
  }
});

const knightOf = async (token = ctx.T1) => (await api("GET", `/sessions/${ctx.session}`, token)).json.data.knight;

describe("halaqa knight", () => {
  test("nobody is suggested before any recitation or evaluation", () => {
    assert.deepEqual(ctx.beforeRecitation.suggested, []);
  });

  test("the top total is suggested; nothing is decided yet", async () => {
    const knight = await knightOf();
    assert.deepEqual(knight.suggested, [String(ctx.a._id)]);
    assert.equal(knight.status, null);
    assert.equal(knight.canDecide, true);
    assert.equal(knight.canSetMin, true);
  });

  test("a minimum above everyone's total removes the suggestion", async () => {
    const res = await api("PUT", `/sessions/${ctx.session}/knight`, ctx.T1, { minScore: 50 });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual((await knightOf()).suggested, []);
    assert.equal((await Halaqa.findById(ctx.halaqa._id).lean()).knightMinScore, 50);
    await api("PUT", `/sessions/${ctx.session}/knight`, ctx.T1, { minScore: null });
    assert.deepEqual((await knightOf()).suggested, [String(ctx.a._id)]);
  });

  test("bad minimum and absent students are refused; supervisor cannot change the minimum", async () => {
    assert.equal((await api("PUT", `/sessions/${ctx.session}/knight`, ctx.T1, { minScore: 60 })).status, 400);
    assert.equal((await api("PUT", `/sessions/${ctx.session}/knight`, ctx.T1, { students: [String(ctx.c._id)] })).status, 400);
    assert.equal((await api("PUT", `/sessions/${ctx.session}/knight`, ctx.S1, { minScore: 40 })).status, 403);
  });

  test("teacher picks a different knight; it waits for the room report", async () => {
    const res = await api("PUT", `/sessions/${ctx.session}/knight`, ctx.T1, { students: [String(ctx.b._id)] });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.json.data.selected, [String(ctx.b._id)]);
    assert.equal(await Message.countDocuments({ kind: "halaqa_knights" }), 0);
  });

  test("the knight card goes to the room together with the published report", async () => {
    const done = await api("PATCH", `/sessions/${ctx.session}`, ctx.T1, { status: "completed" });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.equal(await Message.countDocuments({ kind: "halaqa_knights" }), 0, "review is on: nothing before publishing");
    const pub = await api("POST", `/sessions/${ctx.session}/publish-report`, ctx.S1);
    assert.equal(pub.status, 200, JSON.stringify(pub.json));
    const card = await Message.findOne({ kind: "halaqa_knights" }).lean();
    assert.ok(card, "knight card posted");
    assert.equal(card.payload.title, "فارس الحلقة");
    assert.deepEqual(card.payload.students.map((st) => st.id), [String(ctx.b._id)]);
  });

  test("changing the choice after publishing updates the same card", async () => {
    const res = await api("PUT", `/sessions/${ctx.session}/knight`, ctx.S1, { students: [String(ctx.a._id), String(ctx.b._id)] });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const cards = await Message.find({ kind: "halaqa_knights" }).lean();
    assert.equal(cards.length, 1);
    assert.equal(cards[0].payload.title, "فرسان الحلقة");
    assert.equal(cards[0].payload.students.length, 2);
  });
});
