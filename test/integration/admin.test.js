const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const FollowUp = require("../../models/studentFollowUpModel");
const AuditLog = require("../../models/auditLogModel");
const User = require("../../models/userModel");
const { today, addDays } = require("../../utils/dates");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

const TODAY = today();
const ctx = {};
const api = (method, path, token, body) => h.api(method, path, { token, body });

before(async () => {
  await h.start();
  const admin = await h.createUser({ name: "مدير المرحلة الثانية", phone: "01000000001", role: "admin" });
  const t1 = await h.createUser({ name: "معلم أ", phone: "01100000001", role: "teacher" });
  const t2 = await h.createUser({ name: "معلم ب", phone: "01100000002", role: "teacher" });
  const t3 = await h.createUser({ name: "معلم بدون حلقة", phone: "01100000003", role: "teacher" });
  const sup = await h.createUser({ name: "مشرف أ", phone: "01100000011", role: "supervisor" });
  const p1 = await h.createUser({ name: "ولي أمر أول", phone: "01200000001", role: "parent" });
  const p2 = await h.createUser({ name: "ولي أمر ثان", phone: "01200000002", role: "parent", temporary: true, password: "TempPass123" });
  const hA = await Halaqa.create({ name: "حلقة أ", teacher: t1._id, days: [0, 1, 2, 3, 4, 5, 6] });
  const hB = await Halaqa.create({ name: "حلقة ب", teacher: t2._id, days: [0, 1, 2, 3, 4, 5, 6] });
  const hOff = await Halaqa.create({ name: "حلقة متوقفة", teacher: t2._id, active: false });
  await Halaqa.collection.updateMany({ _id: { $in: [hA._id, hB._id] } }, { $set: { createdAt: new Date(Date.now() - 10 * 86400000) } });
  const students = [];
  for (let i = 0; i < 6; i += 1) {
    students.push(await Student.create({ fullName: `طالب رقم ${i + 1}`, age: 8 + i, gender: "male", parent: i < 3 ? p1._id : p2._id, halaqa: i < 2 ? hA._id : null, level: i % 2 ? "متوسط" : "مبتدئ" }));
  }
  const inactive = await Student.create({ fullName: "طالب متوقف", age: 9, gender: "male", parent: p2._id, active: false });
  Object.assign(ctx, { admin, t1, t2, t3, sup, p1, p2, hA, hB, hOff, students, inactive });
  for (const [key, phone] of [["A", "01000000001"], ["T1", "01100000001"], ["T2", "01100000002"], ["S", "01100000011"], ["P1", "01200000001"]]) {
    ctx[key] = (await h.login(phone)).token;
  }
  // جلسة في حلقة أ بها حضور للطالب 1 (لاختبار الحفاظ على التاريخ بعد النقل)
  const session = await api("POST", "/sessions", ctx.T1, { halaqa: String(hA._id), date: addDays(TODAY, -1) });
  ctx.session = session.json.data._id;
  await api("PUT", `/sessions/${ctx.session}/attendance`, ctx.T1, { records: [{ student: String(students[0]._id), attendance: "absent" }, { student: String(students[1]._id), attendance: "present" }] });
});

describe("student list (admin)", () => {
  test("pagination, filters and parent-phone search", async () => {
    const page1 = await api("GET", "/students?page=1&limit=3", ctx.A);
    assert.equal(page1.json.results, 3);
    assert.equal(page1.json.total, 7);
    assert.equal(page1.json.pages, 3);
    assert.deepEqual(page1.json.levels, ["متوسط", "مبتدئ"].sort());
    assert.equal((await api("GET", "/students?page=1&halaqa=none&active=true", ctx.A)).json.total, 4);
    assert.equal((await api("GET", `/students?page=1&teacher=${ctx.t1._id}`, ctx.A)).json.total, 2);
    assert.equal((await api("GET", "/students?page=1&level=متوسط", ctx.A)).json.total, 3);
    assert.equal((await api("GET", "/students?page=1&keyword=٠١٢٠٠٠٠٠٠٠٢", ctx.A)).json.total, 4, "search by parent phone (Arabic digits)");
    const ids = await api("GET", "/students?halaqa=none&active=true&idsOnly=true", ctx.A);
    assert.equal(ids.json.results, 4);
  });
});

describe("bulk operations", () => {
  test("preview changes nothing and explains each student", async () => {
    const ids = [...ctx.students.map((s) => String(s._id)), String(ctx.inactive._id)];
    const res = await api("POST", "/students/bulk", ctx.A, { action: "assign", halaqa: String(ctx.hB._id), ids, preview: true });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.eligible, 6);
    assert.equal(res.json.data.skipped, 1);
    assert.equal(res.json.data.items.find((i) => i.id === String(ctx.inactive._id)).reason, "inactive");
    assert.ok(res.json.data.warnings.some((w) => w.includes("2 طالب سينتقل")));
    assert.equal(await Student.countDocuments({ halaqa: ctx.hB._id }), 0);
  });

  test("assign: unassigned get assigned, others transferred, history kept, audit recorded", async () => {
    const ids = [...ctx.students.map((s) => String(s._id)), String(ctx.inactive._id), String(ctx.students[0]._id)];
    const res = await api("POST", "/students/bulk", ctx.A, { action: "assign", halaqa: String(ctx.hB._id), ids });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.done, 6);
    assert.equal(res.json.data.skipped, 1);
    assert.equal(await Student.countDocuments({ halaqa: ctx.hB._id }), 6);
    assert.equal(await FollowUp.countDocuments({ report: ctx.session }), 2, "attendance history untouched");
    const again = await api("POST", "/students/bulk", ctx.A, { action: "assign", halaqa: String(ctx.hB._id), ids: [String(ctx.students[0]._id)] });
    assert.equal(again.json.data.items[0].reason, "already", "no duplicate assignment");
    const log = await AuditLog.findOne({ action: "students.bulk_assign" }).lean();
    assert.equal(log.meta.count, 6);
    assert.equal(String(log.actor), String(ctx.admin._id));
    // المعلم الجديد يرى تاريخ الطالب، والقديم لم يعد يرى الطالب
    assert.equal((await api("GET", `/students/${ctx.students[0]._id}/follow-ups`, ctx.T2)).json.total, 1);
    assert.equal((await api("GET", `/students/${ctx.students[0]._id}`, ctx.T1)).status, 404);
  });

  test("validation and authorization", async () => {
    const one = [String(ctx.students[0]._id)];
    assert.equal((await api("POST", "/students/bulk", ctx.A, { action: "assign", halaqa: String(ctx.hOff._id), ids: one })).status, 400, "inactive halaqa");
    assert.equal((await api("POST", "/students/bulk", ctx.A, { action: "explode", ids: one })).status, 400);
    assert.equal((await api("POST", "/students/bulk", ctx.A, { action: "assign", halaqa: String(ctx.hA._id), ids: [] })).status, 400);
    assert.equal((await api("POST", "/students/bulk", ctx.A, { action: "assign", halaqa: String(ctx.hA._id), ids: Array(501).fill(one[0]) })).status, 400);
    assert.equal((await api("POST", "/students/bulk", ctx.A, { action: "assign", halaqa: String(ctx.hA._id), ids: ["nope"] })).status, 400);
    for (const token of [ctx.T1, ctx.S, ctx.P1]) {
      assert.equal((await api("POST", "/students/bulk", token, { action: "assign", halaqa: String(ctx.hA._id), ids: one })).status, 403);
    }
  });

  test("concurrent bulk assigns never leave a student in two states or double-count", async () => {
    const ids = ctx.students.slice(2, 6).map((s) => String(s._id));
    await api("POST", "/students/bulk", ctx.A, { action: "unassign", ids });
    const [a, b] = await Promise.all([
      api("POST", "/students/bulk", ctx.A, { action: "assign", halaqa: String(ctx.hA._id), ids }),
      api("POST", "/students/bulk", ctx.A, { action: "assign", halaqa: String(ctx.hB._id), ids }),
    ]);
    const inA = await Student.countDocuments({ _id: { $in: ids }, halaqa: ctx.hA._id });
    const inB = await Student.countDocuments({ _id: { $in: ids }, halaqa: ctx.hB._id });
    assert.equal(inA + inB, 4);
    assert.equal(a.json.data.done + b.json.data.done >= 4, true);
    const reported = [...a.json.data.items, ...b.json.data.items];
    for (const id of ids) {
      const finalHalaqa = String((await Student.findById(id)).halaqa);
      const winners = reported.filter((item) => item.id === id && item.status === "done");
      assert.ok(winners.length >= 1, "each student reported done at least once");
      assert.ok(finalHalaqa === String(ctx.hA._id) || finalHalaqa === String(ctx.hB._id));
    }
  });

  test("deactivate / activate / unassign", async () => {
    const ids = [String(ctx.students[5]._id), String(ctx.inactive._id)];
    const off = await api("POST", "/students/bulk", ctx.A, { action: "deactivate", ids });
    assert.equal(off.json.data.done, 1);
    assert.equal(off.json.data.items.find((i) => i.id === String(ctx.inactive._id)).reason, "already_inactive");
    const on = await api("POST", "/students/bulk", ctx.A, { action: "activate", ids });
    assert.equal(on.json.data.done, 2);
    const un = await api("POST", "/students/bulk", ctx.A, { action: "unassign", ids: [String(ctx.inactive._id)] });
    assert.equal(un.json.data.items[0].reason, "no_halaqa");
  });
});

describe("teachers and supervisors", () => {
  test("teacher list shows halaqas, students and real activity; filter teachers without halaqas", async () => {
    const list = await api("GET", "/users?role=teacher", ctx.A);
    const t1 = list.json.data.find((u) => u.name === "معلم أ");
    assert.equal(t1.sessionsLast30, 1);
    assert.ok(t1.lastSessionDate);
    const idle = await api("GET", "/users?role=teacher&withoutHalaqas=true", ctx.A);
    assert.deepEqual(idle.json.data.map((u) => u.name), ["معلم بدون حلقة"]);
  });

  test("transfer halaqa responsibility: access moves, history attribution stays", async () => {
    assert.equal((await api("POST", `/users/${ctx.t1._id}/transfer-halaqas`, ctx.A, { toTeacher: String(ctx.sup._id) })).status, 400, "target must be a teacher");
    const res = await api("POST", `/users/${ctx.t1._id}/transfer-halaqas`, ctx.A, { toTeacher: String(ctx.t3._id) });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.moved, 1);
    assert.equal((await api("GET", `/sessions/${ctx.session}`, ctx.T1)).status, 404, "previous teacher loses access");
    const t3 = (await h.login("01100000003")).token;
    const view = await api("GET", `/sessions/${ctx.session}`, t3);
    assert.equal(view.status, 200);
    assert.equal(view.json.data.canEdit, false, "cannot rewrite the previous teacher's session");
    assert.equal(view.json.data.students.some((s) => s.student.parent !== undefined), false);
    assert.ok(await AuditLog.exists({ action: "teacher.transfer_halaqas" }));
    await api("POST", `/users/${ctx.t3._id}/transfer-halaqas`, ctx.A, { toTeacher: String(ctx.t1._id) });
  });

  test("supervisor assignment and immediate revocation", async () => {
    assert.equal((await api("GET", `/halaqas/${ctx.hA._id}`, ctx.S)).status, 404);
    const add = await api("PUT", `/users/${ctx.sup._id}/halaqas`, ctx.A, { add: [String(ctx.hA._id)] });
    assert.equal(add.json.data.added, 1);
    assert.equal((await api("GET", `/halaqas/${ctx.hA._id}`, ctx.S)).status, 200);
    assert.equal((await api("GET", `/sessions/${ctx.session}`, ctx.S)).status, 200);
    const overview = await api("GET", "/teacher/overview", ctx.S);
    assert.deepEqual(overview.json.data.teachers.map((t) => t.name), ["معلم أ"]);
    await api("PUT", `/users/${ctx.sup._id}/halaqas`, ctx.A, { remove: [String(ctx.hA._id)] });
    for (const path of [`/halaqas/${ctx.hA._id}`, `/sessions/${ctx.session}`, `/analytics/halaqas/${ctx.hA._id}`]) {
      assert.equal((await api("GET", path, ctx.S)).status, 404, `revoked: ${path}`);
    }
    assert.equal((await api("GET", "/sessions", ctx.S)).json.total, 0);
    assert.equal((await api("PUT", `/users/${ctx.sup._id}/halaqas`, ctx.S, { add: [String(ctx.hA._id)] })).status, 403, "supervisor cannot self-assign");
    assert.equal((await api("PATCH", `/users/${ctx.t1._id}`, ctx.S, { active: false })).status, 403);
    assert.ok(await AuditLog.exists({ action: "supervisor.assign" }));
  });
});

describe("parents", () => {
  test("parent list with children, pending-password filter, link and re-link", async () => {
    const list = await api("GET", "/users?role=parent&page=1", ctx.A);
    assert.equal(list.json.total, 2);
    assert.equal(list.json.data.find((u) => u.name === "ولي أمر ثان").childrenCount, 4);
    assert.equal((await api("GET", "/users?role=parent&passwordPending=true", ctx.A)).json.results, 1);
    const relink = await api("PATCH", `/students/${ctx.students[3]._id}`, ctx.A, { parent: String(ctx.p1._id) });
    assert.equal(relink.status, 200);
    assert.equal(relink.json.data.parent._id, String(ctx.p1._id));
    const log = await AuditLog.findOne({ action: "student.parent_change" }).lean();
    assert.equal(log.changes[0].field, "parent");
    const fresh = await api("PATCH", `/students/${ctx.students[4]._id}`, ctx.A, { parentPhone: "01200000099", parentName: "ولي أمر جديد" });
    assert.ok(fresh.json.parentCredentials.temporaryPassword, "new parent credentials returned once");
    assert.equal((await api("PATCH", `/students/${ctx.students[4]._id}`, ctx.P1, { parent: String(ctx.p1._id) })).status, 403);
    assert.equal((await api("GET", `/students/${ctx.students[4]._id}`, ctx.P1)).status, 404, "parent cannot see children not linked to him");
  });

  test("password reset by admin only, audited without the password", async () => {
    assert.equal((await api("PATCH", `/users/${ctx.p1._id}/reset-password`, ctx.S)).status, 403);
    assert.equal((await api("PATCH", `/users/${ctx.p1._id}/reset-password`, ctx.T1)).status, 403);
    const res = await api("PATCH", `/users/${ctx.p1._id}/reset-password`, ctx.A);
    const temp = res.json.data.temporaryPassword;
    const all = JSON.stringify(await AuditLog.find().lean());
    assert.equal(all.includes(temp), false, "temporary password never stored in audit");
    assert.equal(/password"|token"|refreshToken/i.test(all), false);
    assert.ok(await AuditLog.exists({ action: "user.password_reset", "entity.id": ctx.p1._id }));
  });
});

describe("audit log access", () => {
  test("admin only, filterable by student (including bulk operations)", async () => {
    // ولي الأمر الأول أُعيدت كلمة مروره في الاختبار السابق (جلسته أُلغيت)، فنستخدم ولي أمر جديد
    await h.createUser({ name: "ولي أمر للتدقيق", phone: "01200000077", role: "parent" });
    const parent = (await h.login("01200000077")).token;
    for (const token of [ctx.T1, ctx.S, parent]) assert.equal((await api("GET", "/admin/audit", token)).status, 403);
    const forStudent = await api("GET", `/admin/audit?entity=${ctx.students[0]._id}`, ctx.A);
    assert.ok(forStudent.json.data.some((item) => item.action === "students.bulk_assign"));
    const page = await api("GET", "/admin/audit?page=1&limit=2", ctx.A);
    assert.equal(page.json.results, 2);
    assert.ok(page.json.total >= 5);
    assert.equal((await api("PATCH", "/admin/audit", ctx.A, {})).status, 404, "no update API");
    assert.equal((await api("DELETE", "/admin/audit", ctx.A)).status, 404, "no delete API");
  });

  test("halaqa and account changes are recorded with before/after", async () => {
    await api("PATCH", `/halaqas/${ctx.hB._id}`, ctx.A, { supervisor: String(ctx.sup._id) });
    const log = await AuditLog.findOne({ action: "halaqa.supervisor_change", "entity.id": ctx.hB._id }).lean();
    assert.equal(log.changes[0].to, String(ctx.sup._id));
    await api("PATCH", `/users/${ctx.t3._id}`, ctx.A, { active: false });
    const status = await AuditLog.findOne({ action: "user.status", "entity.id": ctx.t3._id }).lean();
    assert.deepEqual([status.changes[0].from, status.changes[0].to], [true, false]);
    await api("PATCH", `/users/${ctx.t3._id}`, ctx.A, { active: true });
  });
});

describe("admin overview and reports", () => {
  test("overview: today's sessions and actionable attention items", async () => {
    await Student.updateOne({ _id: ctx.students[2]._id }, { halaqa: null });
    const res = await api("GET", "/admin/overview", ctx.A);
    const ops = res.json.data.operations;
    assert.equal(ops.today.planned, 2);
    assert.equal(ops.today.notStarted, 2);
    const keys = ops.attention.map((item) => item.key);
    assert.ok(keys.includes("unassigned"));
    assert.ok(keys.includes("pendingParents"));
    assert.ok(ops.attention.every((item) => item.path && item.count > 0));
  });

  test("admin report: real numbers, filters, insufficient data, admin only", async () => {
    const res = await api("GET", `/admin/reports?from=${addDays(TODAY, -6)}&to=${TODAY}`, ctx.A);
    assert.equal(res.status, 200);
    const data = res.json.data;
    assert.equal(data.sessions.total, 1);
    assert.equal(data.attendance.recorded, 2);
    assert.equal(data.attendance.percent, 50);
    assert.ok(data.halaqas.find((row) => row.name === "حلقة أ").missingSessions >= 1);
    assert.equal(data.distribution.unassigned, 2, "طالب 3 + الطالب الذي أُعيد تفعيله بدون حلقة");
    const byTeacher = await api("GET", `/admin/reports?teacher=${ctx.t2._id}`, ctx.A);
    assert.ok(byTeacher.json.data.halaqas.every((row) => row.teacher.name === "معلم ب"));
    const empty = await api("GET", "/admin/reports?from=2025-01-01&to=2025-01-31", ctx.A);
    assert.equal(empty.json.data.insufficient, true);
    assert.equal(empty.json.data.attendance.percent, null);
    for (const token of [ctx.T1, ctx.S]) assert.equal((await api("GET", "/admin/reports", token)).status, 403);
  });

  test("frequent absences follow the documented definition (3+ unexcused)", async () => {
    const yusuf = ctx.students[0];
    await Student.updateOne({ _id: yusuf._id }, { halaqa: ctx.hA._id });
    for (const offset of [-2, -3]) {
      const s = await api("POST", "/sessions", ctx.T1, { halaqa: String(ctx.hA._id), date: addDays(TODAY, offset) });
      await api("PUT", `/sessions/${s.json.data._id}/attendance`, ctx.T1, { records: [{ student: String(yusuf._id), attendance: "absent" }] });
    }
    const overview = await api("GET", "/teacher/overview", ctx.T1);
    assert.equal(overview.json.data.needsAction.frequentAbsences[0].absences, 3);
    const report = await api("GET", `/admin/reports?from=${addDays(TODAY, -6)}&to=${TODAY}`, ctx.A);
    assert.equal(report.json.data.frequentAbsentees[0].student.fullName, yusuf.fullName);
    assert.ok((await User.findById(ctx.t1._id)).active);
  });
});
