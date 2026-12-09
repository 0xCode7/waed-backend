const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const HalaqaReport = require("../../models/halaqaReportModel");
const FollowUp = require("../../models/studentFollowUpModel");
const Subscription = require("../../models/subscriptionModel");
const Payment = require("../../models/paymentModel");
const h = require("../support/testServer");

const TEACHER_NOTE = "ملاحظة-داخلية-سرية-للمعلم";
const GENERAL_NOTE = "ملاحظة-عامة-غير-مصنفة";
const SUB_NOTE = "ملاحظة-إدارية-على-الاشتراك";
const PAY_NOTE = "ملاحظة-إدارية-على-الدفعة";

before(h.start);
after(h.stop);

const ctx = {};
before(async () => {
  await h.start();
  const admin = await h.createUser({ name: "مدير العزل", phone: "01000000001", role: "admin" });
  const t1 = await h.createUser({ name: "المعلم الأول", phone: "01100000001", role: "teacher" });
  const t2 = await h.createUser({ name: "المعلم الثاني", phone: "01100000002", role: "teacher" });
  const p1 = await h.createUser({ name: "ولي الأمر الأول", phone: "01200000001", role: "parent" });
  const p2 = await h.createUser({ name: "ولي الأمر الثاني", phone: "01200000002", role: "parent" });
  const hA = await Halaqa.create({ name: "حلقة أ", teacher: t1._id });
  const hB = await Halaqa.create({ name: "حلقة ب", teacher: t2._id });
  const s1 = await Student.create({ fullName: "ابن الأول", age: 9, gender: "male", parent: p1._id, halaqa: hA._id });
  const s2 = await Student.create({ fullName: "ابن الثاني", age: 10, gender: "male", parent: p2._id, halaqa: hB._id });
  const sOff = await Student.create({ fullName: "ابن موقوف", age: 7, gender: "female", parent: p1._id, halaqa: hA._id, active: false });
  const report = await HalaqaReport.create({ halaqa: hA._id, teacher: t1._id, date: new Date("2026-11-20"), generalTopic: "سورة الملك", generalNotes: GENERAL_NOTE });
  await FollowUp.create({
    report: report._id, student: s1._id, attendance: "present", newMemorization: "الملك 1-10",
    revision: "جزء عم", recitationRating: "ممتاز", behaviorRating: "جيد جدًا", homework: "مراجعة الملك",
    teacherNotes: TEACHER_NOTE,
  });
  const subscription = await Subscription.create({ student: s1._id, amount: 200, startDate: new Date("2026-11-01"), renewalDate: new Date("2026-12-01"), notes: SUB_NOTE });
  await Payment.create({ subscription: subscription._id, student: s1._id, amount: 200, notes: PAY_NOTE });
  Object.assign(ctx, { admin, t1, t2, p1, p2, hA, hB, s1, s2, sOff, report });
  ctx.A = (await h.login("01000000001")).token;
  ctx.T1 = (await h.login("01100000001")).token;
  ctx.T2 = (await h.login("01100000002")).token;
  ctx.P1 = (await h.login("01200000001")).token;
});

const assertNoNotes = (result, where) => {
  const text = JSON.stringify(result.json);
  for (const note of [TEACHER_NOTE, GENERAL_NOTE, SUB_NOTE, PAY_NOTE]) {
    assert.equal(text.includes(note), false, `${where} leaked "${note}"`);
  }
  assert.equal(/teacherNotes|generalNotes/.test(text), false, `${where} exposes a notes field`);
};

describe("internal notes never reach the parent", () => {
  test("parent dashboard", async () => {
    const res = await h.api("GET", "/parent/dashboard", { token: ctx.P1 });
    assert.equal(res.status, 200);
    assertNoNotes(res, "parent dashboard");
    const kid = res.json.data.children.find((c) => c.id === String(ctx.s1._id));
    assert.equal(kid.overview.lastReport.newMemorization, "الملك 1-10");
    assert.equal(kid.overview.lastReport.recitationRating, "ممتاز");
    // حقول التوافق للواجهة القديمة: قيم آمنة فقط (لا ملاحظات ولا تقييمات مختلقة)
    const report = kid.overview.lastReport;
    assert.equal(report.teacherNote, "لا توجد ملاحظات");
    assert.deepEqual(report.levels, { memorization: "ممتاز", review: "—", tajweed: "—", fluency: "—", commitment: "جيد جدًا" });
    assert.deepEqual(report.strengths, []);
    assert.deepEqual(report.recommendations, ["مراجعة الملك"]);
    assert.deepEqual(kid.overview.upcoming, []);
    assert.deepEqual(kid.overview.announcements, []);
    assert.deepEqual(res.json.data.notifications, []);
    assert.equal(kid.overview.payments.history.length, 1);
  });

  test("student list and student details", async () => {
    assertNoNotes(await h.api("GET", "/students", { token: ctx.P1 }), "GET /students");
    assertNoNotes(await h.api("GET", `/students/${ctx.s1._id}`, { token: ctx.P1 }), "GET /students/:id");
  });

  test("follow-up history endpoint", async () => {
    const res = await h.api("GET", `/students/${ctx.s1._id}/follow-ups`, { token: ctx.P1 });
    assert.equal(res.status, 200);
    assert.equal(res.json.results, 1);
    assert.equal(res.json.data[0].homework, "مراجعة الملك");
    assertNoNotes(res, "GET /students/:id/follow-ups");
  });

  test("subscription endpoint", async () => {
    const res = await h.api("GET", `/students/${ctx.s1._id}/subscription`, { token: ctx.P1 });
    assert.equal(res.status, 200);
    assertNoNotes(res, "GET /students/:id/subscription");
  });

  test("notes are preserved and still visible to admin", async () => {
    const res = await h.api("GET", `/students/${ctx.s1._id}/follow-ups`, { token: ctx.A });
    assert.equal(res.json.data[0].teacherNotes, TEACHER_NOTE);
    assert.equal((await FollowUp.findOne({ student: ctx.s1._id })).teacherNotes, TEACHER_NOTE);
  });
});

describe("parent data isolation", () => {
  test("parent sees only own active children", async () => {
    const res = await h.api("GET", "/students", { token: ctx.P1 });
    assert.deepEqual(res.json.data.map((s) => s.fullName), ["ابن الأول"]);
  });

  test("parent cannot read another family's student, follow-ups or subscription", async () => {
    for (const path of [`/students/${ctx.s2._id}`, `/students/${ctx.s2._id}/follow-ups`, `/students/${ctx.s2._id}/subscription`]) {
      assert.equal((await h.api("GET", path, { token: ctx.P1 })).status, 404, path);
    }
  });

  test("parent cannot read an inactive child or staff/admin endpoints", async () => {
    assert.equal((await h.api("GET", `/students/${ctx.sOff._id}`, { token: ctx.P1 })).status, 404);
    for (const path of ["/users", "/halaqas", "/reports", "/admin/overview", "/admin/subscriptions"]) {
      assert.equal((await h.api("GET", path, { token: ctx.P1 })).status, 403, path);
    }
  });

  test("parent cannot write anything", async () => {
    assert.equal((await h.api("PATCH", `/students/${ctx.s1._id}`, { token: ctx.P1, body: { fullName: "x" } })).status, 403);
    assert.equal((await h.api("POST", "/reports", { token: ctx.P1, body: { halaqa: String(ctx.hA._id), date: "2026-11-21" } })).status, 403);
  });
});

describe("teacher isolation after halaqa reassignment", () => {
  test("before reassignment: teacher sees only own halaqa data", async () => {
    assert.equal((await h.api("GET", `/students/${ctx.s2._id}`, { token: ctx.T1 })).status, 404);
    assert.equal((await h.api("GET", `/reports/${ctx.report._id}`, { token: ctx.T2 })).status, 404);
    assert.equal((await h.api("GET", `/reports/${ctx.report._id}`, { token: ctx.T1 })).status, 200);
  });

  test("after halaqa A moves from T1 to T2: T1 loses read/write, T2 can read history", async () => {
    const moved = await h.api("PATCH", `/halaqas/${ctx.hA._id}`, { token: ctx.A, body: { teacher: String(ctx.t2._id) } });
    assert.equal(moved.status, 200);

    assert.equal((await h.api("GET", `/reports/${ctx.report._id}`, { token: ctx.T1 })).status, 404, "old teacher read");
    assert.equal((await h.api("GET", "/reports", { token: ctx.T1 })).json.results, 0, "old teacher list");
    assert.equal((await h.api("PATCH", `/reports/${ctx.report._id}`, { token: ctx.T1, body: { generalTopic: "x" } })).status, 404, "old teacher edit");
    assert.equal((await h.api("POST", `/reports/${ctx.report._id}/follow-ups`, {
      token: ctx.T1, body: { student: String(ctx.s1._id), attendance: "absent" },
    })).status, 404, "old teacher follow-up");
    assert.equal((await h.api("GET", `/students/${ctx.s1._id}`, { token: ctx.T1 })).status, 404, "old teacher student");

    const t2List = await h.api("GET", `/reports?halaqa=${ctx.hA._id}`, { token: ctx.T2 });
    assert.equal(t2List.json.results, 1, "new teacher sees halaqa history");
    assert.equal(t2List.json.data[0].teacher.name, "المعلم الأول", "historical attribution preserved");
    assert.equal((await h.api("PATCH", `/reports/${ctx.report._id}`, { token: ctx.T2, body: { generalTopic: "x" } })).status, 404,
      "new teacher cannot rewrite the previous teacher's record");

    const own = await h.api("POST", "/reports", { token: ctx.T2, body: { halaqa: String(ctx.hA._id), date: "2026-11-27" } });
    assert.equal(own.status, 201);
    assert.equal(own.json.data.teacher, String(ctx.t2._id));
    const fu = await h.api("POST", `/reports/${own.json.data._id}/follow-ups`, {
      token: ctx.T2, body: { student: String(ctx.s1._id), attendance: "present" },
    });
    assert.equal(fu.status, 201);
  });

  test("teacher cannot query reports of a halaqa that is not theirs", async () => {
    const res = await h.api("GET", `/reports?halaqa=${ctx.hB._id}`, { token: ctx.T1 });
    assert.equal(res.json.results, 0);
  });
});
