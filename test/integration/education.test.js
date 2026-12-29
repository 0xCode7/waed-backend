const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const HalaqaReport = require("../../models/halaqaReportModel");
const FollowUp = require("../../models/studentFollowUpModel");
const Homework = require("../../models/homeworkModel");
const { today, addDays, dateFromDay } = require("../../utils/dates");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

const INTERNAL = "ملاحظة-داخلية-للمعلم-فقط";
const SESSION_NOTE = "ملاحظة-عامة-داخلية-للجلسة";
const HW_NOTE = "ملاحظة-داخلية-على-الواجب";
const PARENT_NOTE = "أحسن يوسف اليوم، يحتاج تثبيت آخر آيتين";
const TODAY = today();
const YESTERDAY = addDays(TODAY, -1);
const ctx = {};

before(async () => {
  await h.start();
  const admin = await h.createUser({ name: "مدير التعليم", phone: "01000000001", role: "admin" });
  const t1 = await h.createUser({ name: "المعلم الأول", phone: "01100000001", role: "teacher" });
  const t2 = await h.createUser({ name: "المعلم الثاني", phone: "01100000002", role: "teacher" });
  const s1 = await h.createUser({ name: "المشرف الأول", phone: "01100000011", role: "supervisor" });
  const s2 = await h.createUser({ name: "المشرف الثاني", phone: "01100000012", role: "supervisor" });
  const p1 = await h.createUser({ name: "ولي أمر يوسف", phone: "01200000001", role: "parent" });
  const p2 = await h.createUser({ name: "ولي أمر آخر", phone: "01200000002", role: "parent" });
  // حلقة A تنعقد كل الأيام (لاختبار جلسة اليوم والجلسات الناقصة)
  const hA = await Halaqa.create({ name: "حلقة الفجر", teacher: t1._id, supervisor: s1._id, days: [0, 1, 2, 3, 4, 5, 6], startTime: "16:00" });
  const hB = await Halaqa.create({ name: "حلقة العصر", teacher: t2._id, days: [6] });
  const hOff = await Halaqa.create({ name: "حلقة متوقفة", teacher: t1._id, active: false });
  await Halaqa.collection.updateOne({ _id: hA._id }, { $set: { createdAt: new Date(Date.now() - 20 * 86400000) } });
  const yusuf = await Student.create({ fullName: "يوسف التجريبي", age: 9, gender: "male", parent: p1._id, halaqa: hA._id, level: "متوسط" });
  const omar = await Student.create({ fullName: "عمر التجريبي", age: 10, gender: "male", parent: p2._id, halaqa: hA._id });
  const khaled = await Student.create({ fullName: "خالد التجريبي", age: 8, gender: "male", parent: p2._id, halaqa: hB._id });
  Object.assign(ctx, { admin, t1, t2, s1, s2, p1, p2, hA, hB, hOff, yusuf, omar, khaled });
  for (const [key, phone] of [["A", "01000000001"], ["T1", "01100000001"], ["T2", "01100000002"], ["S1", "01100000011"], ["S2", "01100000012"], ["P1", "01200000001"], ["P2", "01200000002"]]) {
    ctx[key] = (await h.login(phone)).token;
  }
});

const api = (method, path, token, body) => h.api(method, path, { token, body });
const noInternal = (res, where) => {
  const text = JSON.stringify(res.json);
  for (const note of [INTERNAL, SESSION_NOTE, HW_NOTE]) assert.equal(text.includes(note), false, `${where} leaked "${note}"`);
  assert.equal(/teacherNotes|generalNotes|teacherNote"/.test(text.replace(/"teacherNote":"لا توجد ملاحظات"/g, "")), false, `${where} exposes an internal notes field`);
};

describe("opening sessions", () => {
  test("teacher opens yesterday's session once (idempotent)", async () => {
    const first = await api("POST", "/sessions", ctx.T1, { halaqa: String(ctx.hA._id), date: YESTERDAY });
    assert.equal(first.status, 201);
    assert.equal(first.json.data.status, "open");
    assert.equal(first.json.data.day, YESTERDAY);
    const again = await api("POST", "/sessions", ctx.T1, { halaqa: String(ctx.hA._id), date: YESTERDAY });
    assert.equal(again.status, 200);
    assert.equal(again.json.created, false);
    assert.equal(again.json.data._id, first.json.data._id);
    ctx.sY = first.json.data._id;
  });

  test("concurrent opens create a single session", async () => {
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => api("POST", "/sessions", ctx.T2, { halaqa: String(ctx.hB._id) })));
    const ids = new Set([a, b, c].map((r) => r.json.data._id));
    assert.equal(ids.size, 1);
    assert.equal(await HalaqaReport.countDocuments({ halaqa: ctx.hB._id, day: TODAY }), 1);
  });

  test("rejects future dates, too-old dates (teacher), inactive halaqas and other teachers' halaqas", async () => {
    assert.equal((await api("POST", "/sessions", ctx.T1, { halaqa: String(ctx.hA._id), date: addDays(TODAY, 1) })).status, 400);
    assert.equal((await api("POST", "/sessions", ctx.T1, { halaqa: String(ctx.hA._id), date: addDays(TODAY, -10) })).status, 400);
    assert.equal((await api("POST", "/sessions", ctx.T1, { halaqa: String(ctx.hOff._id) })).status, 400);
    assert.equal((await api("POST", "/sessions", ctx.T1, { halaqa: String(ctx.hB._id) })).status, 404);
    assert.equal((await api("POST", "/sessions", ctx.T1, { halaqa: "nope" })).status, 400);
    assert.equal((await api("POST", "/sessions", ctx.T1, { halaqa: String(ctx.hA._id), date: "2026-13-40" })).status, 400);
  });

  test("supervisors and parents cannot open sessions; admin can open older sessions", async () => {
    assert.equal((await api("POST", "/sessions", ctx.S1, { halaqa: String(ctx.hA._id) })).status, 403);
    assert.equal((await api("POST", "/sessions", ctx.P1, { halaqa: String(ctx.hA._id) })).status, 403);
    const old = await api("POST", "/sessions", ctx.A, { halaqa: String(ctx.hA._id), date: addDays(TODAY, -10) });
    assert.equal(old.status, 201);
    assert.equal(old.json.data.teacher, String(ctx.t1._id), "admin-opened session is attributed to the halaqa teacher");
    ctx.sOld = old.json.data._id;
  });
});

describe("reading a session", () => {
  test("teacher sees roster and can edit; supervisor reads only; others get 404/403", async () => {
    const t1 = await api("GET", `/sessions/${ctx.sY}`, ctx.T1);
    assert.equal(t1.status, 200);
    assert.equal(t1.json.data.canEdit, true);
    assert.deepEqual(t1.json.data.students.map((s) => s.student.fullName).sort(), ["عمر التجريبي", "يوسف التجريبي"]);
    const sup = await api("GET", `/sessions/${ctx.sY}`, ctx.S1);
    assert.equal(sup.status, 200);
    assert.equal(sup.json.data.canEdit, false);
    assert.equal((await api("GET", `/sessions/${ctx.sY}`, ctx.T2)).status, 404);
    assert.equal((await api("GET", `/sessions/${ctx.sY}`, ctx.S2)).status, 404);
    assert.equal((await api("GET", `/sessions/${ctx.sY}`, ctx.P1)).status, 403);
  });
});

describe("attendance", () => {
  test("bulk save, validation and scope", async () => {
    const ok = await api("PUT", `/sessions/${ctx.sY}/attendance`, ctx.T1, {
      records: [{ student: String(ctx.yusuf._id), attendance: "present" }, { student: String(ctx.omar._id), attendance: "absent" }],
    });
    assert.equal(ok.status, 200);
    // «حاضر» أو «متأخر» حسب ساعة التشغيل (التأخير من وقت الوصول)
    assert.equal(ok.json.data.counts.present + ok.json.data.counts.late, 1);
    assert.equal(ok.json.data.counts.absent, 1);
    const path = `/sessions/${ctx.sY}/attendance`;
    assert.equal((await api("PUT", path, ctx.T1, { records: [{ student: String(ctx.khaled._id), attendance: "present" }] })).status, 400, "student of another halaqa");
    assert.equal((await api("PUT", path, ctx.T1, { records: [{ student: String(ctx.yusuf._id), attendance: "present" }, { student: String(ctx.yusuf._id), attendance: "late" }] })).status, 400, "duplicate");
    assert.equal((await api("PUT", path, ctx.T1, { records: [{ student: String(ctx.yusuf._id), attendance: "sleeping" }] })).status, 400, "invalid status");
    assert.equal((await api("PUT", path, ctx.T1, { records: [] })).status, 400);
    assert.equal((await api("PUT", path, ctx.S1, { records: [{ student: String(ctx.yusuf._id), attendance: "present" }] })).status, 403);
    assert.equal((await api("PUT", path, ctx.T2, { records: [{ student: String(ctx.yusuf._id), attendance: "present" }] })).status, 404);
  });

  test("concurrent saves never duplicate a student's record", async () => {
    const body = { records: [{ student: String(ctx.yusuf._id), attendance: "present" }] };
    await Promise.all([1, 2, 3, 4].map(() => api("PUT", `/sessions/${ctx.sY}/attendance`, ctx.T1, body)));
    assert.equal(await FollowUp.countDocuments({ report: ctx.sY, student: ctx.yusuf._id }), 1);
  });
});

describe("recitation, grades, notes and homework", () => {
  test("saves a full structured record with homework", async () => {
    const res = await api("PUT", `/sessions/${ctx.sY}/students/${ctx.yusuf._id}`, ctx.T1, {
      memorization: { surah: 67, fromAyah: 1, toAyah: 10, grade: "excellent", mistakes: 1 },
      review: { surah: 78, fromAyah: 1, toAyah: 40, grade: "very_good", mistakes: 3 },
      overallGrade: "very_good",
      parentNote: PARENT_NOTE,
      teacherNotes: INTERNAL,
      homework: [{ type: "memorization", portion: { surah: 67, fromAyah: 11, toAyah: 20 } }],
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.record.memorization.toAyah, 10);
    const hw = res.json.data.homework.find((item) => item.type === "memorization");
    assert.equal(hw.dueDay, TODAY, "default due day = next meeting day");
    await HalaqaReport.updateOne({ _id: ctx.sY }, { generalNotes: SESSION_NOTE });
    await Homework.updateOne({ _id: hw._id }, { teacherNote: HW_NOTE });
    ctx.hw1 = hw._id;
  });

  test("validates portions, grades, notes and attendance rules", async () => {
    const path = `/sessions/${ctx.sY}/students/${ctx.yusuf._id}`;
    const bad = [
      [{ memorization: { surah: 115, fromAyah: 1, toAyah: 2 } }, "surah 115"],
      [{ memorization: { surah: 67, fromAyah: 1, toAyah: 31 } }, "Al-Mulk has 30 ayahs"],
      [{ memorization: { surah: 67, fromAyah: 10, toAyah: 2 } }, "from > to"],
      [{ memorization: { surah: 67, fromAyah: 1, toAyah: 2, grade: "amazing" } }, "grade"],
      [{ memorization: { surah: 67, fromAyah: 1, toAyah: 2, mistakes: -1 } }, "mistakes"],
      [{ overallGrade: "top" }, "overall grade"],
      [{ parentNote: "x".repeat(501) }, "note length"],
      [{ homework: [{ type: "memorization" }] }, "homework without portion or description"],
      [{ homework: [{ type: "memorization", portion: { surah: 1, fromAyah: 1, toAyah: 7 } }, { type: "memorization", description: "x" }] }, "two homework of same type"],
      [{ homework: [{ type: "memorization", description: "x", dueDay: addDays(TODAY, 90) }] }, "due too far"],
    ];
    for (const [body, name] of bad) {
      const res = await api("PUT", path, ctx.T1, body);
      assert.equal(res.status, 400, `${name} → ${res.status}`);
    }
    const absent = await api("PUT", `/sessions/${ctx.sY}/students/${ctx.omar._id}`, ctx.T1, { memorization: { surah: 1, fromAyah: 1, toAyah: 7 } });
    assert.equal(absent.status, 400, "no recitation for an absent student");
    assert.equal((await api("PUT", `/sessions/${ctx.sY}/students/${ctx.khaled._id}`, ctx.T1, { attendance: "present" })).status, 400, "student outside halaqa");
    assert.equal((await api("PUT", path, ctx.T2, { overallGrade: "good" })).status, 404, "other teacher");
    assert.equal((await api("PUT", path, ctx.S1, { overallGrade: "good" })).status, 403, "supervisor");
  });

  test("bulk homework goes to present students only by default", async () => {
    const res = await api("POST", `/sessions/${ctx.sY}/homework`, ctx.T1, { homework: { type: "review", description: "مراجعة سورة النبأ كاملة" } });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.count, 1);
    assert.equal(await Homework.countDocuments({ session: ctx.sY, type: "review" }), 1);
  });
});

describe("publishing to parents", () => {
  test("while the session is open the parent sees nothing from it", async () => {
    const dash = await api("GET", "/parent/dashboard", ctx.P1);
    const kid = dash.json.data.children[0];
    assert.equal(kid.overview.lastReport, null);
    assert.equal(kid.overview.homework.pending.length, 0);
    const history = await api("GET", `/students/${ctx.yusuf._id}/follow-ups`, ctx.P1);
    assert.equal(history.json.total, 0);
  });

  test("after completion the parent sees the real follow-up and homework, never internal notes", async () => {
    const done = await api("PATCH", `/sessions/${ctx.sY}`, ctx.T1, { status: "completed", generalTopic: "سورة الملك" });
    assert.equal(done.status, 200);
    assert.equal(done.json.data.status, "completed");

    const dash = await api("GET", "/parent/dashboard", ctx.P1);
    noInternal(dash, "parent dashboard");
    const kid = dash.json.data.children[0];
    assert.equal(kid.overview.lastReport.memorization.surah, 67);
    assert.equal(kid.overview.lastReport.parentNote, PARENT_NOTE);
    assert.equal(kid.overview.homework.pending.length, 2);
    assert.ok(kid.overview.homework.pending.every((item) => item.teacherNote === undefined));
    assert.equal(kid.overview.attendance.present, 1);

    const history = await api("GET", `/students/${ctx.yusuf._id}/follow-ups`, ctx.P1);
    noInternal(history, "parent follow-ups");
    assert.equal(history.json.total, 1);
    assert.equal(history.json.data[0].parentNote, PARENT_NOTE);
    noInternal(await api("GET", `/students/${ctx.yusuf._id}`, ctx.P1), "parent student details");
    noInternal(await api("GET", "/students", ctx.P1), "parent student list");
  });

  test("staff still see internal notes; other parents see nothing", async () => {
    const staff = await api("GET", `/students/${ctx.yusuf._id}/follow-ups`, ctx.T1);
    assert.equal(staff.json.data[0].teacherNotes, INTERNAL);
    const sup = await api("GET", `/students/${ctx.yusuf._id}/follow-ups`, ctx.S1);
    assert.equal(sup.json.data[0].teacherNotes, INTERNAL);
    assert.equal((await api("GET", `/students/${ctx.yusuf._id}/follow-ups`, ctx.P2)).status, 404);
  });

  test("parent endpoints are blocked from staff APIs", async () => {
    for (const path of [`/sessions/${ctx.sY}`, "/sessions", `/analytics/students/${ctx.yusuf._id}`, `/analytics/halaqas/${ctx.hA._id}`, `/students/${ctx.yusuf._id}/education`, "/teacher/overview"]) {
      assert.equal((await api("GET", path, ctx.P1)).status, 403, path);
    }
  });
});

describe("today's session: homework follow-up and suggestions", () => {
  test("pending homework is shown for checking and pre-fills today's memorization", async () => {
    const open = await api("POST", "/sessions", ctx.T1, { halaqa: String(ctx.hA._id) });
    assert.equal(open.status, 201);
    ctx.sT = open.json.data._id;
    const session = await api("GET", `/sessions/${ctx.sT}`, ctx.T1);
    const row = session.json.data.students.find((s) => s.student.fullName === "يوسف التجريبي");
    assert.equal(row.homeworkToCheck.length, 2);
    assert.deepEqual(row.suggestions.memorization, { surah: 67, fromAyah: 11, toAyah: 20 });
  });

  test("checking homework in the session and recording the new portion", async () => {
    const res = await api("PUT", `/sessions/${ctx.sT}/students/${ctx.yusuf._id}`, ctx.T1, {
      attendance: "late",
      memorization: { surah: 67, fromAyah: 11, toAyah: 20, grade: "good" },
      homeworkChecks: [{ id: String(ctx.hw1), status: "done" }],
    });
    assert.equal(res.status, 200);
    const hw = await Homework.findById(ctx.hw1);
    assert.equal(hw.status, "done");
    assert.equal(String(hw.checkedSession), ctx.sT);
    const foreign = await Homework.create({ student: ctx.khaled._id, halaqa: ctx.hB._id, session: ctx.sOld, assignedBy: ctx.t2._id, description: "x", dueDay: TODAY });
    const idor = await api("PUT", `/sessions/${ctx.sT}/students/${ctx.yusuf._id}`, ctx.T1, { homeworkChecks: [{ id: String(foreign._id), status: "done" }] });
    assert.equal(idor.status, 400, "cannot check another student's homework");
    assert.equal((await api("PATCH", `/homework/${foreign._id}`, ctx.T1, { status: "done" })).status, 404, "other teacher's student");
    assert.equal((await api("PATCH", `/homework/${ctx.hw1}`, ctx.S1, { status: "pending" })).status, 403, "supervisor");
    assert.equal((await api("PATCH", `/homework/${ctx.hw1}`, ctx.T1, { status: "partial" })).status, 200);
  });
});

describe("edit rules over time and reassignment", () => {
  test("teacher cannot edit sessions older than the edit window; admin can", async () => {
    const res = await api("GET", `/sessions/${ctx.sOld}`, ctx.T1);
    assert.equal(res.json.data.canEdit, false);
    assert.match(res.json.data.readOnlyReason, /الإدارة/);
    const body = { records: [{ student: String(ctx.yusuf._id), attendance: "present" }] };
    assert.equal((await api("PUT", `/sessions/${ctx.sOld}/attendance`, ctx.T1, body)).status, 403);
    assert.equal((await api("PUT", `/sessions/${ctx.sOld}/attendance`, ctx.A, body)).status, 200);
  });

  test("halaqa reassignment: previous teacher loses access, new teacher reads but cannot rewrite", async () => {
    await api("PATCH", `/halaqas/${ctx.hA._id}`, ctx.A, { teacher: String(ctx.t2._id) });
    assert.equal((await api("GET", `/sessions/${ctx.sY}`, ctx.T1)).status, 404);
    const t2 = await api("GET", `/sessions/${ctx.sY}`, ctx.T2);
    assert.equal(t2.status, 200);
    assert.equal(t2.json.data.canEdit, false);
    assert.equal((await api("PUT", `/sessions/${ctx.sY}/students/${ctx.yusuf._id}`, ctx.T2, { overallGrade: "good" })).status, 403);
    await api("PATCH", `/halaqas/${ctx.hA._id}`, ctx.A, { teacher: String(ctx.t1._id) });
  });

  test("student transfer keeps history with the student", async () => {
    await api("PATCH", `/students/${ctx.yusuf._id}`, ctx.A, { halaqa: String(ctx.hB._id) });
    const t2 = await api("GET", `/students/${ctx.yusuf._id}/education`, ctx.T2);
    assert.equal(t2.status, 200);
    assert.equal(t2.json.data.report.summary.memorization.ayahs, 20, "history from the previous halaqa is preserved");
    assert.equal((await api("GET", `/students/${ctx.yusuf._id}/education`, ctx.T1)).status, 404);
    await api("PATCH", `/students/${ctx.yusuf._id}`, ctx.A, { halaqa: String(ctx.hA._id) });
  });

  test("reopening a session hides it from parents again", async () => {
    await api("PATCH", `/sessions/${ctx.sY}`, ctx.T1, { status: "open" });
    const dash = await api("GET", "/parent/dashboard", ctx.P1);
    assert.equal(dash.json.data.children[0].overview.lastReport, null);
    await api("PATCH", `/sessions/${ctx.sY}`, ctx.T1, { status: "completed" });
  });
});

describe("teacher and supervisor views", () => {
  test("teacher student list: scoped, last follow-up, no parent contact data", async () => {
    const res = await api("GET", "/students", ctx.T1);
    assert.deepEqual(res.json.data.map((s) => s.fullName).sort(), ["عمر التجريبي", "يوسف التجريبي"]);
    const yusuf = res.json.data.find((s) => s.fullName === "يوسف التجريبي");
    assert.equal(yusuf.parent, undefined);
    assert.equal(JSON.stringify(res.json).includes("01200000001"), false, "no parent phone");
    assert.equal(yusuf.lastFollowUp.day, TODAY);
    const other = await api("GET", `/students?halaqa=${ctx.hB._id}`, ctx.T1);
    assert.equal(other.json.results, 0);
  });

  test("overview shows today's work and what needs action", async () => {
    const res = await api("GET", "/teacher/overview", ctx.T1);
    assert.equal(res.status, 200);
    const row = res.json.data.todayHalaqas.find((item) => item.name === "حلقة الفجر");
    assert.equal(row.today.status, "open");
    assert.equal(row.today.recorded, 1);
    assert.ok(res.json.data.needsAction.missingSessions.length >= 1, "past scheduled days without sessions");
    assert.ok(res.json.data.needsAction.missingSessions.every((item) => item.day !== YESTERDAY && item.day < TODAY));
    assert.equal(res.json.data.halaqas.some((item) => item.name === "حلقة العصر"), false);
  });

  test("supervisor: scoped read access, no writes, no admin data", async () => {
    const overview = await api("GET", "/teacher/overview", ctx.S1);
    assert.deepEqual(overview.json.data.halaqas.map((item) => item.name), ["حلقة الفجر"]);
    const list = await api("GET", "/sessions", ctx.S1);
    assert.ok(list.json.data.every((item) => item.halaqa.name === "حلقة الفجر"));
    assert.equal((await api("GET", "/teacher/overview", ctx.S2)).json.data.halaqas.length, 0);
    assert.equal((await api("PATCH", `/sessions/${ctx.sT}`, ctx.S1, { status: "completed" })).status, 403);
    for (const path of ["/users", `/students/${ctx.yusuf._id}/subscription`, "/admin/overview"]) {
      assert.equal((await api("GET", path, ctx.S1)).status, 403, path);
    }
    assert.equal((await api("PATCH", `/students/${ctx.yusuf._id}/progress`, ctx.S1, { level: "x" })).status, 403);
  });
});

describe("reports", () => {
  test("halaqa report is computed from real records", async () => {
    const res = await api("GET", `/analytics/halaqas/${ctx.hA._id}?from=${addDays(TODAY, -6)}&to=${TODAY}`, ctx.T1);
    assert.equal(res.status, 200);
    const data = res.json.data;
    assert.equal(data.insufficient, false);
    assert.equal(data.sessionsCount.total, 2);
    assert.equal(data.sessionsCount.completed, 1);
    assert.equal(data.summary.memorization.ayahs, 20);
    assert.equal(data.summary.review.ayahs, 40);
    assert.equal(data.summary.attendance.recorded, 3);
    const yusuf = data.students.find((row) => row.student.fullName === "يوسف التجريبي");
    assert.equal(yusuf.summary.attendance.percent, 100);
    assert.equal(yusuf.summary.memorization.ayahs, 20);
    const omar = data.students.find((row) => row.student.fullName === "عمر التجريبي");
    assert.equal(omar.summary.attendance.percent, 0);
    assert.ok(Array.isArray(data.missingSessions) && data.missingSessions.length >= 1);
  });

  test("empty periods are reported as insufficient, not as zeros pretending to be data", async () => {
    const res = await api("GET", `/analytics/halaqas/${ctx.hA._id}?from=2025-01-01&to=2025-01-31`, ctx.T1);
    assert.equal(res.json.data.insufficient, true);
    assert.equal(res.json.data.summary.attendance.percent, null);
  });

  test("student report and period validation", async () => {
    const res = await api("GET", `/analytics/students/${ctx.yusuf._id}?from=${addDays(TODAY, -6)}&to=${TODAY}`, ctx.S1);
    assert.equal(res.status, 200);
    assert.equal(res.json.data.basedOnSessions, 2);
    assert.equal(res.json.data.summary.memorization.ayahs, 20);
    assert.equal(res.json.data.homework.assigned, 2);
    assert.equal((await api("GET", `/analytics/students/${ctx.yusuf._id}?from=${TODAY}&to=${YESTERDAY}`, ctx.T1)).status, 400);
    assert.equal((await api("GET", `/analytics/students/${ctx.yusuf._id}?from=2024-01-01&to=${TODAY}`, ctx.T1)).status, 400);
    assert.equal((await api("GET", `/analytics/halaqas/${ctx.hA._id}`, ctx.T2)).status, 404);
    assert.equal((await api("GET", `/analytics/halaqas/${ctx.hA._id}`, ctx.S2)).status, 404);
    assert.equal((await api("GET", `/analytics/students/${ctx.khaled._id}`, ctx.T1)).status, 404);
  });
});

describe("admin: supervisors and schedule", () => {
  test("supervisor assignment and schedule days are validated", async () => {
    assert.equal((await api("PATCH", `/halaqas/${ctx.hB._id}`, ctx.A, { supervisor: String(ctx.t1._id) })).status, 400, "teacher is not a supervisor");
    assert.equal((await api("PATCH", `/halaqas/${ctx.hB._id}`, ctx.A, { days: [7] })).status, 400);
    const ok = await api("PATCH", `/halaqas/${ctx.hB._id}`, ctx.A, { supervisor: String(ctx.s2._id), days: [1, 3], startTime: "17:30" });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json.data.effectiveDays, [1, 3]);
    assert.equal((await api("GET", "/teacher/overview", ctx.S2)).json.data.halaqas.length, 1);
    const sup = await api("GET", "/users?role=supervisor", ctx.A);
    assert.equal(sup.json.data.find((u) => u.name === "المشرف الثاني").halaqas.length, 1);
    const created = await api("POST", "/users", ctx.A, { name: "مشرفة جديدة", phone: "01100000013", role: "supervisor" });
    assert.equal(created.status, 201);
  });

  test("legacy /reports cannot create a duplicate session for the same day", async () => {
    const res = await api("POST", "/reports", ctx.T1, { halaqa: String(ctx.hA._id), date: `${TODAY}T10:00:00Z` });
    assert.equal(res.status, 409);
  });

  test("legacy sessions without status count as completed for parents", async () => {
    const legacy = await HalaqaReport.collection.insertOne({ halaqa: ctx.hA._id, teacher: ctx.t1._id, date: dateFromDay(addDays(TODAY, -3)), createdAt: new Date(), updatedAt: new Date() });
    await FollowUp.create({ report: legacy.insertedId, student: ctx.omar._id, attendance: "present", newMemorization: "سورة الفاتحة" });
    const history = await api("GET", `/students/${ctx.omar._id}/follow-ups`, ctx.P2);
    assert.ok(history.json.data.some((item) => item.newMemorization === "سورة الفاتحة"));
  });
});
