// تقييم اليوم من 50 في الجلسة: وقت الوصول التلقائي والمعدّل، بنود المعلم، الفجر من المبادرة، وإلزام الإكمال قبل إنهاء الجلسة
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const FollowUp = require("../../models/studentFollowUpModel");
const { Initiative, InitiativeEntry } = require("../../models/initiativeModel");
const { today } = require("../../utils/dates");
const Notification = require("../../models/notificationModel");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

const TODAY = today();
const ctx = {};
const api = (method, path, token, body) => h.api(method, path, { token, body });
const portion = (surah, grade) => ({ surah, fromAyah: 1, toAyah: 5, grade });

before(async () => {
  await h.start();
  const t1 = await h.createUser({ name: "معلم التقييم", phone: "01100000201", role: "teacher" });
  const p1 = await h.createUser({ name: "ولي أمر التقييم", phone: "01200000201", role: "parent" });
  const s1 = await h.createUser({ name: "مشرف التقييم", phone: "01100000202", role: "supervisor" });
  const halaqa = await Halaqa.create({ name: "حلقة التقييم", teacher: t1._id, supervisor: s1._id, days: [0, 1, 2, 3, 4, 5, 6], startTime: "16:00" });
  const a = await Student.create({ fullName: "طالب أ", age: 9, gender: "male", parent: p1._id, halaqa: halaqa._id });
  const b = await Student.create({ fullName: "طالب ب", age: 9, gender: "male", parent: p1._id, halaqa: halaqa._id });
  const c = await Student.create({ fullName: "طالب ج", age: 9, gender: "male", parent: p1._id, halaqa: halaqa._id });
  Object.assign(ctx, { t1, p1, halaqa, a, b, c });
  ctx.T1 = (await h.login("01100000201")).token;
  ctx.P1 = (await h.login("01200000201")).token;
  ctx.S1 = (await h.login("01100000202")).token;
  const opened = await api("POST", "/sessions", ctx.T1, { halaqa: String(halaqa._id) });
  assert.ok([200, 201].includes(opened.status), JSON.stringify(opened.json));
  ctx.session = opened.json.data._id;

  // مشاركة فجر معتمدة اليوم للطالب أ (صلاها في المسجد) — تُدرج مباشرة لأن مسار المبادرة مختبر في initiatives.test.js
  const initiative = new mongoose.Types.ObjectId();
  await Initiative.collection.insertOne({ _id: initiative, preset: "fajr", title: "رجال الفجر", status: "active" });
  await InitiativeEntry.collection.insertOne({
    initiative, student: a._id, halaqa: halaqa._id, day: TODAY, method: "declaration", prayerPlace: "mosque_jamaah",
    status: "approved", attempt: new mongoose.Types.ObjectId(),
  });
});

const row = (res, student) => res.json.data.students.find((item) => String(item.student._id) === String(student._id));

describe("daily evaluation out of 50", () => {
  test("marking present in today's session records the arrival time automatically", async () => {
    const res = await api("PUT", `/sessions/${ctx.session}/attendance`, ctx.T1, {
      records: [
        { student: String(ctx.a._id), attendance: "present" },
        { student: String(ctx.b._id), attendance: "present" },
        { student: String(ctx.c._id), attendance: "absent" },
      ],
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const a = await FollowUp.findOne({ report: ctx.session, student: ctx.a._id }).lean();
    const c = await FollowUp.findOne({ report: ctx.session, student: ctx.c._id }).lean();
    assert.ok(a.arrivedAt instanceof Date);
    assert.equal(c.arrivedAt, undefined);
  });

  test("the parent is told as soon as a student arrives, once, and not yet about the absent one", async () => {
    const keys = async () => (await Notification.find({ key: new RegExp(`^arrival:${ctx.session}:`) }).lean()).map((n) => n.key.split(":")[2]).sort();
    assert.deepEqual(await keys(), [String(ctx.a._id), String(ctx.b._id)].sort());
    await api("PUT", `/sessions/${ctx.session}/attendance`, ctx.T1, { records: [{ student: String(ctx.a._id), attendance: "present" }] });
    assert.equal((await keys()).length, 2);
    const view = await api("GET", `/sessions/${ctx.session}`, ctx.T1);
    assert.equal(row(view, ctx.a).parentNotified, true);
    assert.equal(row(view, ctx.c).parentNotified, false);
  });

  test("arriving half an hour after the start makes the student late", async () => {
    const res = await api("PUT", `/sessions/${ctx.session}/students/${ctx.b._id}`, ctx.T1, { attendance: "present", arrivalTime: "16:30" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.data.record.attendance, "late");
    const back = await api("PUT", `/sessions/${ctx.session}/students/${ctx.b._id}`, ctx.T1, { attendance: "late", arrivalTime: "16:05" });
    assert.equal(back.json.data.record.attendance, "present");
  });

  test("teacher fills the evaluation and edits the arrival time; the total is computed", async () => {
    const res = await api("PUT", `/sessions/${ctx.session}/students/${ctx.a._id}`, ctx.T1, {
      attendance: "present",
      memorization: portion(78, "excellent"),
      review: portion(79, "very_good"),
      farReview: portion(80, "weak"),
      arrivalTime: "16:10",
      evaluation: { behavior: 5, behaviorNote: "هادئ", attention: 4, listening: 3, bag: 5 },
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const daily = res.json.data.daily;
    assert.equal(daily.arrivalTime, "16:10");
    assert.equal(daily.minutesLate, 10);
    // 5+4+2 حفظ + 10 فجر (المسجد) + 4 تبكير (تأخير 10 دقائق) + 5+4+3+5
    assert.equal(daily.total, 42);
    assert.equal(daily.max, 50);
    assert.equal(daily.complete, true);
    const saved = await FollowUp.findOne({ report: ctx.session, student: ctx.a._id }).lean();
    assert.ok(saved.arrivalEdited?.at, "manual arrival edit is recorded");
  });

  test("partial evaluation updates merge, invalid values are rejected", async () => {
    const path = `/sessions/${ctx.session}/students/${ctx.a._id}`;
    const ok = await api("PUT", path, ctx.T1, { attendance: "present", evaluation: { attention: 5 } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.record.evaluation.behavior, 5);
    assert.equal(ok.json.data.record.evaluation.attention, 5);
    assert.equal((await api("PUT", path, ctx.T1, { attendance: "present", evaluation: { bag: 3 } })).status, 400);
    assert.equal((await api("PUT", path, ctx.T1, { attendance: "present", evaluation: { listening: 6 } })).status, 400);
    assert.equal((await api("PUT", path, ctx.T1, { attendance: "present", arrivalTime: "4pm" })).status, 400);
  });

  test("the session page shows each student's daily evaluation", async () => {
    const res = await api("GET", `/sessions/${ctx.session}`, ctx.T1);
    assert.equal(res.status, 200);
    assert.equal(res.json.data.session.startTime, "16:00");
    assert.equal(row(res, ctx.a).daily.total, 43);
    assert.equal(row(res, ctx.b).daily.complete, false);
    assert.equal(row(res, ctx.b).daily.items.find((i) => i.key === "fajr").points, 0);
    assert.equal(row(res, ctx.c).daily, null);
  });

  test("the session cannot be completed while a present student is not fully evaluated", async () => {
    const blocked = await api("PATCH", `/sessions/${ctx.session}`, ctx.T1, { status: "completed", dailyEvaluation: true });
    assert.equal(blocked.status, 400);
    assert.equal(blocked.json.code, "EVALUATION_INCOMPLETE");
    assert.match(blocked.json.message, /أكمل تقييم 1 طالب/);

    // الواجهات القديمة (بدون خانات التقييم) لا ترسل dailyEvaluation فلا تُمنع أثناء الانتقال
    const legacy = await api("PATCH", `/sessions/${ctx.session}`, ctx.T1, { status: "completed" });
    assert.equal(legacy.status, 200, JSON.stringify(legacy.json));
    assert.equal((await api("PATCH", `/sessions/${ctx.session}`, ctx.T1, { status: "open" })).status, 200);

    const fill = await api("PUT", `/sessions/${ctx.session}/students/${ctx.b._id}`, ctx.T1, {
      attendance: "present",
      memorization: portion(81, "good"),
      review: portion(82, "repeat"),
      farReview: portion(83, "good"),
      evaluation: { behavior: 3, attention: 3, listening: 3, bag: 0, behaviorNote: "يحتاج تشجيع" },
      shareBehavior: true,
      shareReport: true,
      parentNote: "بارك الله فيك، استمر",
    });
    assert.equal(fill.status, 200, JSON.stringify(fill.json));
    const done = await api("PATCH", `/sessions/${ctx.session}`, ctx.T1, { status: "completed", dailyEvaluation: true });
    assert.equal(done.status, 200, JSON.stringify(done.json));
  });

  test("parents never receive the evaluation fields or an unshared behavior note", async () => {
    const res = await api("GET", "/parent/dashboard", ctx.P1);
    const text = JSON.stringify(res.json);
    assert.equal(text.includes("هادئ"), false);
    assert.equal(/"evaluation"|"arrivalEdited"|"behaviorNote"|"shareBehavior"/.test(text), false);
  });

  test("the teacher's chosen shares reach the parent privately", async () => {
    const res = await api("GET", `/students/${ctx.b._id}/follow-ups`, ctx.P1);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const record = res.json.data.find((item) => item.sharedWithParent);
    assert.ok(record, "shared snapshot is visible to the parent");
    assert.equal(record.sharedWithParent.behavior.note, "يحتاج تشجيع");
    assert.equal(record.sharedWithParent.report.max, 50);
    assert.equal(record.parentNote, "بارك الله فيك، استمر");
    const other = await api("GET", `/students/${ctx.a._id}/follow-ups`, ctx.P1);
    assert.equal(JSON.stringify(other.json).includes("sharedWithParent"), false);
  });

  test("the memorization map counts the completed session for the parent", async () => {
    const res = await api("GET", `/students/${ctx.b._id}/memorization-map`, ctx.P1);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.data.totalAyahs, 6236);
    const infitar = res.json.data.surahs.find((item) => item.surah === 82);
    assert.ok(res.json.data.surahs.find((item) => item.surah === 81).memorized >= 5);
    assert.equal(infitar.memorized, 0, "review portions are not memorization");
    assert.equal(typeof res.json.data.juzs[29].memorized, "number");
  });

  test("the teacher's completed report waits for the supervisor's review before reaching the room", async () => {
    const rooms = await api("GET", "/chat/conversations", ctx.P1);
    const room = rooms.json.data.find((item) => item.type === "halaqa");
    const before = await api("GET", `/chat/conversations/${room.id}/messages`, ctx.P1);
    assert.equal(before.json.data.filter((m) => m.kind === "session_report").length, 0, "not published before review");

    const queue = await api("GET", "/sessions/report-review", ctx.S1);
    assert.equal(queue.status, 200, JSON.stringify(queue.json));
    assert.deepEqual(queue.json.data.items.map((item) => String(item._id)), [String(ctx.session)]);
    assert.equal((await api("GET", "/sessions/report-review", ctx.T1)).json.data.items.length, 0, "teachers have nothing to review");

    assert.equal((await api("POST", `/sessions/${ctx.session}/publish-report`, ctx.T1)).status, 403);
    const published = await api("POST", `/sessions/${ctx.session}/publish-report`, ctx.S1);
    assert.equal(published.status, 200, JSON.stringify(published.json));
    assert.equal((await api("GET", "/sessions/report-review", ctx.S1)).json.data.items.length, 0);
  });

  test("completing the session posts one report card to the halaqa room, without private data", async () => {
    const rooms = await api("GET", "/chat/conversations", ctx.P1);
    const room = rooms.json.data.find((item) => item.type === "halaqa");
    assert.ok(room, "parent is a member of the halaqa room");
    const messages = await api("GET", `/chat/conversations/${room.id}/messages`, ctx.P1);
    const cards = messages.json.data.filter((m) => m.kind === "session_report");
    assert.equal(cards.length, 1, "re-completing the session updates the same card");
    const report = cards[0].payload;
    assert.deepEqual(report.attendance, { present: 2, recorded: 3 });
    assert.deepEqual(report.students.map((r) => r.name).sort(), ["طالب أ", "طالب ب"].sort());
    assert.deepEqual(report.fajrHeroes, ["طالب أ"]);
    const text = JSON.stringify(cards[0]);
    assert.equal(text.includes("طالب ج"), false, "absent students are not named");
    for (const leak of ["هادئ", "يحتاج تشجيع", "behavior", "total", "evaluation", "arrivedAt"]) {
      assert.equal(text.includes(leak), false, `room card leaked ${leak}`);
    }
  });

  test("the teacher sends the first-attendees card with the chosen students and design", async () => {
    const url = `/sessions/${ctx.session}/first-attendees`;
    assert.equal((await api("POST", url, ctx.P1, { students: [String(ctx.a._id)] })).status, 403);
    assert.equal((await api("POST", url, ctx.T1, { students: [String(ctx.c._id)] })).status, 400, "absent student");
    assert.equal((await api("POST", url, ctx.T1, { students: [String(ctx.a._id)], design: "<x>" })).status, 400);
    const sent = await api("POST", url, ctx.T1, { students: [String(ctx.b._id), String(ctx.a._id)], design: "first-star" });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    const room = (await api("GET", "/chat/conversations", ctx.P1)).json.data.find((item) => item.type === "halaqa");
    const cards = (await api("GET", `/chat/conversations/${room.id}/messages`, ctx.P1)).json.data.filter((m) => m.kind === "first_attendees");
    assert.equal(cards.length, 1);
    assert.equal(cards[0].payload.design, "first-star");
    assert.deepEqual(cards[0].payload.students.map((item) => item.name), ["طالب ب", "طالب أ"]);
  });

  test("behavior notes appear on the staff-only student card", async () => {
    const card = await api("GET", `/students/${ctx.a._id}/card`, ctx.T1);
    assert.equal(card.status, 200, JSON.stringify(card.json));
    const auto = card.json.data.incidents.find((item) => item.source === "daily_evaluation");
    assert.equal(auto.description, "هادئ");
    assert.equal(card.json.data.attendance.present, 1);
    assert.equal((await api("GET", `/students/${ctx.a._id}/card`, ctx.P1)).status, 403);

    const added = await api("POST", `/students/${ctx.a._id}/incidents`, ctx.T1, { kind: "parent_complaint", description: "شكوى تجريبية", action: "تم التواصل" });
    assert.equal(added.status, 201, JSON.stringify(added.json));
    assert.equal((await api("POST", `/students/${ctx.a._id}/incidents`, ctx.T1, { kind: "nope", description: "x" })).status, 400);
    assert.equal((await api("DELETE", `/students/${ctx.a._id}/incidents/${auto.id}`, ctx.T1)).status, 400);
    assert.equal((await api("DELETE", `/students/${ctx.a._id}/incidents/${added.json.data.id}`, ctx.T1)).status, 200);
    assert.equal((await api("GET", `/students/${ctx.a._id}/photo`, ctx.P1)).status, 404);
  });
});
