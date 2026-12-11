// التسميع والتقارير: المراجعة البعيدة، أخطاء الآيات، الصفحات، التقرير اليومي، وعدم تسريب الملاحظات الداخلية
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const { today } = require("../../utils/dates");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

const ctx = {};
const DAY = today();
const SECRET = "ملاحظة داخلية لا تصل لولي الأمر";
const api = (method, path, token, body) => h.api(method, path, { token, body });
const ok = (res, status = 200) => assert.equal(res.status, status, JSON.stringify(res.json));

before(async () => {
  await h.start();
  const teacher = await h.createUser({ name: "معلم التسميع", phone: "01100000081", role: "teacher" });
  const parent = await h.createUser({ name: "ولي أمر التسميع", phone: "01200000081", role: "parent" });
  const halaqa = await Halaqa.create({ name: "حلقة التسميع", teacher: teacher._id, days: [0, 1, 2, 3, 4, 5, 6] });
  const s1 = await Student.create({ fullName: "طالب التسميع", age: 11, gender: "male", parent: parent._id, halaqa: halaqa._id });
  const s2 = await Student.create({ fullName: "طالب غائب", age: 11, gender: "male", parent: parent._id, halaqa: halaqa._id });
  Object.assign(ctx, { teacher, parent, halaqa, s1, s2 });
  ctx.T = (await h.login("01100000081")).token;
  ctx.P = (await h.login("01200000081")).token;
  const session = await api("POST", "/sessions", ctx.T, { halaqa: String(halaqa._id), date: DAY });
  ctx.session = session.json.data._id;
});

test("records near/far review and ayah-linked mistakes with validation", async () => {
  const body = {
    attendance: "present",
    memorization: { surah: 67, fromAyah: 1, toAyah: 12, grade: "very_good", mistakes: 2 },
    review: { surah: 78, fromAyah: 1, toAyah: 40, grade: "excellent" },
    farReview: { surah: 2, fromAyah: 1, toAyah: 25, grade: "good" },
    mistakeLog: [{ kind: "hifz", part: "memorization", surah: 67, ayah: 3 }, { kind: "tajweed", surah: 67, ayah: 7, note: "مد" }],
    parentNote: "أحسنت", teacherNotes: SECRET,
  };
  ok(await api("PUT", `/sessions/${ctx.session}/students/${ctx.s1._id}`, ctx.T, { ...body, mistakeLog: [{ kind: "x", surah: 67, ayah: 3 }] }), 400);
  ok(await api("PUT", `/sessions/${ctx.session}/students/${ctx.s1._id}`, ctx.T, { ...body, mistakeLog: [{ kind: "hifz", surah: 67, ayah: 31 }] }), 400);
  const saved = await api("PUT", `/sessions/${ctx.session}/students/${ctx.s1._id}`, ctx.T, body);
  ok(saved);
  assert.equal(saved.json.data.record.farReview.toAyah, 25);
  assert.equal(saved.json.data.record.mistakeLog.length, 2);
  ok(await api("PUT", `/sessions/${ctx.session}/students/${ctx.s2._id}`, ctx.T, { attendance: "absent", farReview: { surah: 2, fromAyah: 1, toAyah: 5 } }), 400);
  ok(await api("PUT", `/sessions/${ctx.session}/students/${ctx.s2._id}`, ctx.T, { attendance: "absent" }));
  ok(await api("PATCH", `/sessions/${ctx.session}`, ctx.T, { status: "completed" }));
});

test("daily report: pages, far review, mistakes — no internal notes, no invented values", async () => {
  const res = await api("GET", `/exports/students/${ctx.s1._id}/report?period=day&day=${DAY}`, ctx.P);
  ok(res);
  const data = res.json.data;
  assert.equal(data.period.kind, "day");
  assert.equal(data.summary.sessions, 1);
  assert.equal(data.summary.memorization.ayahs, 12);
  assert.equal(data.summary.memorization.pages, 1); // الملك 1–12 في الصفحة 562
  assert.equal(data.summary.farReview.ayahs, 25);
  assert.deepEqual(data.summary.loggedMistakes, { hifz: 1, tajweed: 1 });
  assert.equal(data.sessions[0].memorization.pages, "ص 562");
  assert.equal(data.sessions[0].farReview.pages, "ص 2–5");
  assert.equal(data.sessions[0].mistakes[1].ayah, "الملك 7");
  assert.ok(!JSON.stringify(res.json).includes(SECRET));
  const absent = await api("GET", `/exports/students/${ctx.s2._id}/report?period=day&day=${DAY}`, ctx.P);
  assert.equal(absent.json.data.summary.averageGrade, null);
  assert.equal(absent.json.data.summary.memorization.ayahs, 0);
  ok(await api("GET", `/exports/students/${ctx.s1._id}/report?period=day&day=2026-13-40`, ctx.P), 400);
  const child = await api("GET", `/parent/children/${ctx.s1._id}/report`, ctx.P);
  ok(child);
  assert.ok(!JSON.stringify(child.json).includes(SECRET));
});
