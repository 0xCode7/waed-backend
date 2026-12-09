// Phase 04: البرامج المتخصصة والمجموعات والتسجيل — بيانات وهمية فقط
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const Enrollment = require("../../models/enrollmentModel");
const AuditLog = require("../../models/auditLogModel");
const { today, addDays } = require("../../utils/dates");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

const TODAY = today();
const LINK = "https://meet.example.com/abc-defg-hij";
const ctx = {};
const api = (method, path, token, body) => h.api(method, path, { token, body });
const ok = (res, status = 200) => assert.equal(res.status, status, JSON.stringify(res.json));

before(async () => {
  await h.start();
  const admin = await h.createUser({ name: "مدير البرامج", phone: "01000000041", role: "admin" });
  const t1 = await h.createUser({ name: "معلم المجموعة الأولى", phone: "01100000041", role: "teacher" });
  const t2 = await h.createUser({ name: "معلم المجموعة الثانية", phone: "01100000042", role: "teacher" });
  const t3 = await h.createUser({ name: "معلم خارج البرنامج", phone: "01100000043", role: "teacher" });
  const sup = await h.createUser({ name: "مشرف البرنامج", phone: "01100000044", role: "supervisor" });
  const sup2 = await h.createUser({ name: "مشرف آخر", phone: "01100000045", role: "supervisor" });
  const p1 = await h.createUser({ name: "ولي أمر أول", phone: "01200000041", role: "parent" });
  const p2 = await h.createUser({ name: "ولي أمر ثان", phone: "01200000042", role: "parent" });
  const hX = await Halaqa.create({ name: "حلقة تقليدية", teacher: t3._id, days: [0, 1, 2, 3, 4, 5, 6] });
  const kids = await Student.create([
    { fullName: "أحمد سامي", age: 10, gender: "male", parent: p1._id, halaqa: hX._id },
    { fullName: "سارة سامي", age: 8, gender: "female", parent: p1._id },
    { fullName: "خالد عمر", age: 11, gender: "male", parent: p2._id },
    { fullName: "ليلى عمر", age: 9, gender: "female", parent: p2._id },
    { fullName: "طالب متوقف", age: 9, gender: "male", parent: p2._id, active: false },
  ]);
  Object.assign(ctx, { admin, t1, t2, t3, sup, sup2, p1, p2, hX, kids });
  for (const [key, phone] of [["A", "01000000041"], ["T1", "01100000041"], ["T2", "01100000042"], ["T3", "01100000043"], ["S", "01100000044"], ["S2", "01100000045"], ["P1", "01200000041"], ["P2", "01200000042"]]) {
    ctx[key] = (await h.login(phone)).token;
  }
});

describe("program types", () => {
  test("defaults are seeded and admin manages types; others cannot", async () => {
    const list = await api("GET", "/programs/types", ctx.A);
    ok(list);
    assert.ok(list.json.data.length >= 8);
    ctx.typeId = list.json.data[0]._id;
    const created = await api("POST", "/programs/types", ctx.A, { name: "برنامج صيفي" });
    ok(created, 201);
    assert.equal((await api("POST", "/programs/types", ctx.A, { name: "برنامج صيفي" })).status, 409);
    assert.equal((await api("POST", "/programs/types", ctx.T1, { name: "نوع معلم" })).status, 403);
    assert.equal((await api("GET", "/programs/types", ctx.P1)).status, 403);
    ok(await api("PATCH", `/programs/types/${created.json.data._id}`, ctx.A, { active: false }));
    const active = await api("GET", "/programs/types", ctx.A);
    assert.ok(!active.json.data.some((type) => type.name === "برنامج صيفي"), "disabled type hidden from pickers");
    ctx.disabledType = created.json.data._id;
  });
});

describe("programs", () => {
  test("create validates dates and status conflicts", async () => {
    const base = { name: "برنامج التجويد المكثف", type: ctx.typeId, deliveryMode: "online" };
    assert.equal((await api("POST", "/programs", ctx.A, { ...base, startDate: TODAY, endDate: addDays(TODAY, -1) })).status, 400);
    assert.equal((await api("POST", "/programs", ctx.A, { ...base, status: "running", startDate: addDays(TODAY, 5) })).status, 400);
    assert.equal((await api("POST", "/programs", ctx.A, { ...base, status: "open", startDate: addDays(TODAY, -30), endDate: addDays(TODAY, -1) })).status, 400);
    assert.equal((await api("POST", "/programs", ctx.A, { ...base, type: ctx.disabledType })).status, 400);
    assert.equal((await api("POST", "/programs", ctx.T1, base)).status, 403);
    const res = await api("POST", "/programs", ctx.A, {
      ...base, status: "open", startDate: TODAY, endDate: addDays(TODAY, 60), capacity: 4, parentRegistration: true,
      supervisors: [String(ctx.sup._id)], audience: "من 8 إلى 12 سنة",
      plan: { objectives: ["إتقان أحكام النون الساكنة"], units: [{ title: "الوحدة الأولى", topics: ["الإظهار", "الإدغام"], period: "الأسبوع 1-2" }, { title: "الوحدة الثانية" }], completionCriteria: "اجتياز الاختبار" },
    });
    ok(res, 201);
    ctx.program = res.json.data;
    const other = await api("POST", "/programs", ctx.A, { name: "برنامج آخر", type: ctx.typeId, status: "draft" });
    ok(other, 201);
    ctx.otherProgram = other.json.data;
  });

  test("groups are created with teacher, supervisor, capacity and meeting link (https only, no credentials)", async () => {
    const path = `/programs/${ctx.program._id}/groups`;
    assert.equal((await api("POST", path, ctx.A, { name: "مجموعة", teacher: String(ctx.t1._id), meetingLink: "http://insecure.example.com" })).status, 400);
    assert.equal((await api("POST", path, ctx.A, { name: "مجموعة", teacher: String(ctx.t1._id), meetingLink: "https://user:pass@meet.example.com/x" })).status, 400);
    assert.equal((await api("POST", path, ctx.A, { name: "مجموعة", teacher: String(ctx.sup._id) })).status, 400);
    const g1 = await api("POST", path, ctx.A, { name: "المجموعة الأولى", teacher: String(ctx.t1._id), supervisor: String(ctx.sup._id), capacity: 2, days: [0, 1, 2, 3, 4, 5, 6], startTime: "17:00", meetingLink: LINK });
    ok(g1, 201);
    assert.equal(g1.json.data.deliveryMode, "online", "inherits program delivery mode");
    const g2 = await api("POST", path, ctx.A, { name: "المجموعة الثانية", teacher: String(ctx.t2._id), capacity: 2, deliveryMode: "in_person", location: "القاعة 2" });
    ok(g2, 201);
    ctx.g1 = g1.json.data;
    ctx.g2 = g2.json.data;
    ok(await api("PATCH", `${path}/${ctx.g2._id}`, ctx.A, { supervisor: String(ctx.sup2._id) }));
    const log = await AuditLog.findOne({ action: "halaqa.supervisor_change", "entity.id": String(ctx.g2._id) }).lean();
    assert.ok(log, "supervisor change audited");
  });

  test("program groups stay out of the traditional halaqa list and cannot be used as a halaqa", async () => {
    const list = await api("GET", "/halaqas", ctx.A);
    assert.ok(!list.json.data.some((item) => item._id === ctx.g1._id));
    const withGroups = await api("GET", `/halaqas?program=${ctx.program._id}`, ctx.A);
    assert.equal(withGroups.json.data.length, 2);
    const teacherList = await api("GET", "/halaqas", ctx.T1);
    assert.ok(teacherList.json.data.some((item) => item._id === ctx.g1._id), "teacher sees the group in his halaqas");
    assert.equal((await api("PATCH", `/students/${ctx.kids[1]._id}`, ctx.A, { halaqa: ctx.g1._id })).status, 400);
    assert.equal((await api("POST", "/students/bulk", ctx.A, { action: "assign", ids: [String(ctx.kids[1]._id)], halaqa: ctx.g1._id })).status, 400);
  });
});

describe("enrollment", () => {
  test("admin enrolls with preview, duplicates and inactive students are skipped", async () => {
    const path = `/programs/${ctx.program._id}/enrollments`;
    const students = [ctx.kids[0], ctx.kids[2], ctx.kids[4]].map((kid) => String(kid._id));
    const preview = await api("POST", path, ctx.A, { students, preview: true });
    ok(preview);
    assert.deepEqual(preview.json.data.summary, { total: 3, ok: 2, skipped: 1 });
    assert.equal(await Enrollment.countDocuments({ program: ctx.program._id }), 0, "preview writes nothing");
    const res = await api("POST", path, ctx.A, { students });
    ok(res, 201);
    assert.equal(res.json.data.summary.ok, 2);
    const again = await api("POST", path, ctx.A, { students: [String(ctx.kids[0]._id)] });
    assert.equal(again.json.data.items[0].reason, "duplicate");
    assert.equal(await Enrollment.countDocuments({ program: ctx.program._id, student: ctx.kids[0]._id }), 1);
    // نفس الطالب في برنامج آخر مسموح
    ok(await api("POST", `/programs/${ctx.otherProgram._id}/enrollments`, ctx.A, { students: [String(ctx.kids[0]._id)] }), 201);
  });

  test("distribution respects group capacity unless admin overrides", async () => {
    const detail = await api("GET", `/programs/${ctx.program._id}`, ctx.A);
    const ids = detail.json.data.enrollments.map((item) => item._id);
    ctx.enrollmentIds = Object.fromEntries(detail.json.data.enrollments.map((item) => [item.student.fullName, item._id]));
    const assign = await api("POST", `/programs/${ctx.program._id}/enrollments/bulk`, ctx.A, { action: "assign", ids, group: ctx.g1._id });
    ok(assign);
    assert.equal(assign.json.data.summary.ok, 2);
    // المجموعة الأولى سعتها 2 → امتلأت
    ok(await api("POST", `/programs/${ctx.program._id}/enrollments`, ctx.A, { students: [String(ctx.kids[3]._id)] }), 201);
    const leila = await Enrollment.findOne({ student: ctx.kids[3]._id, program: ctx.program._id });
    const full = await api("POST", `/programs/${ctx.program._id}/enrollments/bulk`, ctx.A, { action: "assign", ids: [String(leila._id)], group: ctx.g1._id, preview: true });
    assert.equal(full.json.data.items[0].reason, "group_full");
    const forced = await api("POST", `/programs/${ctx.program._id}/enrollments/bulk`, ctx.A, { action: "assign", ids: [String(leila._id)], group: ctx.g1._id, override: true });
    assert.equal(forced.json.data.summary.ok, 1);
    // نقلها للمجموعة الثانية مع حفظ التاريخ
    const moved = await api("POST", `/programs/${ctx.program._id}/enrollments/bulk`, ctx.A, { action: "transfer", ids: [String(leila._id)], group: ctx.g2._id });
    assert.equal(moved.json.data.summary.ok, 1);
    const after = await Enrollment.findById(leila._id).lean();
    assert.equal(String(after.group), ctx.g2._id);
    assert.deepEqual(after.history.map((item) => item.action), ["add", "assign", "transfer"]);
    assert.equal(String(after.history[2].fromGroup), ctx.g1._id);
  });

  test("program capacity is enforced", async () => {
    // السعة 4: أحمد + خالد + ليلى = 3، يتبقى مقعد واحد
    const extra = await Student.create([{ fullName: "طالب إضافي 1", age: 9, gender: "male", parent: ctx.p2._id }, { fullName: "طالب إضافي 2", age: 9, gender: "male", parent: ctx.p2._id }]);
    const res = await api("POST", `/programs/${ctx.program._id}/enrollments`, ctx.A, { students: extra.map((item) => String(item._id)) });
    assert.deepEqual(res.json.data.items.map((item) => item.status), ["ok", "skipped"]);
    assert.equal(res.json.data.items[1].reason, "program_full");
    ctx.extraEnrollment = (await Enrollment.findOne({ student: extra[0]._id }))._id;
  });

  test("suspend, reactivate, invalid transitions are reported per item", async () => {
    const id = ctx.enrollmentIds["خالد عمر"];
    const path = `/programs/${ctx.program._id}/enrollments/bulk`;
    const res = await api("POST", path, ctx.A, { action: "suspend", ids: [id, String(ctx.extraEnrollment)] });
    assert.deepEqual(res.json.data.summary, { total: 2, ok: 1, skipped: 1, failed: 0 });
    assert.equal(res.json.data.items[1].reason, "invalid_status");
    ok(await api("POST", path, ctx.A, { action: "reactivate", ids: [id] }));
    assert.equal((await Enrollment.findById(id)).status, "enrolled");
    assert.equal((await api("POST", path, ctx.T1, { action: "suspend", ids: [id] })).status, 403);
  });
});

describe("teacher and supervisor scope", () => {
  test("group teacher runs sessions for enrolled students via the existing session system", async () => {
    const session = await api("POST", "/sessions", ctx.T1, { halaqa: ctx.g1._id, date: TODAY });
    ok(session, 201);
    assert.equal(session.json.data.meetingLink, LINK);
    const detail = await api("GET", `/sessions/${session.json.data._id}`, ctx.T1);
    const names = detail.json.data.students.map((item) => item.student.fullName).sort();
    assert.deepEqual(names, ["أحمد سامي", "خالد عمر"]);
    const ahmed = String(ctx.kids[0]._id);
    ok(await api("PUT", `/sessions/${session.json.data._id}/students/${ahmed}`, ctx.T1, {
      attendance: "present", memorization: { surah: 108, fromAyah: 1, toAyah: 3, grade: "excellent" },
      homework: [{ type: "memorization", portion: { surah: 109, fromAyah: 1, toAyah: 6 }, dueDay: addDays(TODAY, 1) }],
    }));
    ok(await api("PUT", `/sessions/${session.json.data._id}/students/${ctx.kids[2]._id}`, ctx.T1, { attendance: "absent" }));
    ok(await api("PATCH", `/sessions/${session.json.data._id}`, ctx.T1, { status: "completed" }));
    ctx.sessionId = session.json.data._id;
    // ملف الطالب الملتحق متاح لمعلم المجموعة، وليس لمعلم مجموعة أخرى
    ok(await api("GET", `/analytics/students/${ahmed}`, ctx.T1));
    assert.equal((await api("GET", `/analytics/students/${ahmed}`, ctx.T2)).status, 404);
    // "طلابي": الطلاب الملتحقون بمجموعته (مع فلتر المجموعة)
    const mine = await api("GET", `/students?halaqa=${ctx.g1._id}`, ctx.T1);
    assert.deepEqual(mine.json.data.map((item) => item.fullName).sort(), ["أحمد سامي", "خالد عمر"]);
    assert.ok(!(await api("GET", "/students", ctx.T2)).json.data.some((item) => item.fullName === "أحمد سامي"));
    // ليلى (المجموعة الثانية) ليست ضمن جلسة المجموعة الأولى
    assert.equal((await api("PUT", `/sessions/${session.json.data._id}/students/${ctx.kids[3]._id}`, ctx.T1, { attendance: "present" })).status, 400);
  });

  test("teachers see only programs and groups in their scope", async () => {
    const t1 = await api("GET", "/programs", ctx.T1);
    assert.deepEqual(t1.json.data.map((p) => p._id), [ctx.program._id]);
    const detail = await api("GET", `/programs/${ctx.program._id}`, ctx.T1);
    ok(detail);
    assert.deepEqual(detail.json.data.groups.map((g) => g.name), ["المجموعة الأولى"], "group teacher sees only his group");
    assert.ok(detail.json.data.enrollments.every((item) => item.group?._id === ctx.g1._id));
    assert.ok(detail.json.data.enrollments.every((item) => item.history === undefined), "history/notes are admin only");
    assert.equal((await api("GET", `/programs/${ctx.program._id}`, ctx.T3)).status, 404);
    assert.equal((await api("GET", `/programs/${ctx.otherProgram._id}`, ctx.T1)).status, 404);
    assert.equal((await api("GET", "/programs", ctx.T3)).json.data.length, 0);
    assert.equal((await api("PATCH", `/programs/${ctx.program._id}`, ctx.T1, { name: "x" })).status, 403);
    assert.equal((await api("POST", `/programs/${ctx.program._id}/groups`, ctx.T1, { name: "x", teacher: String(ctx.t1._id) })).status, 403);
  });

  test("program supervisor sees all groups; group-only supervisor sees his group", async () => {
    const full = await api("GET", `/programs/${ctx.program._id}`, ctx.S);
    assert.equal(full.json.data.groups.length, 2);
    const partial = await api("GET", `/programs/${ctx.program._id}`, ctx.S2);
    assert.deepEqual(partial.json.data.groups.map((g) => g.name), ["المجموعة الثانية"]);
  });

  test("plan units: program teacher may mark, group-only teacher may not", async () => {
    const unit = ctx.program.plan.units[0]._id;
    assert.equal((await api("PATCH", `/programs/${ctx.program._id}/plan/units/${unit}`, ctx.T1, { done: true })).status, 403);
    ok(await api("PATCH", `/programs/${ctx.program._id}`, ctx.A, { teachers: [String(ctx.t1._id)] }));
    const res = await api("PATCH", `/programs/${ctx.program._id}/plan/units/${unit}`, ctx.T1, { done: true });
    ok(res);
    assert.equal(res.json.data.planProgress.percent, 50);
    // تعديل الخطة يحتفظ بإنجاز الوحدة
    const detail = await api("GET", `/programs/${ctx.program._id}`, ctx.A);
    const units = detail.json.data.plan.units.map(({ _id, title }) => ({ _id, title }));
    ok(await api("PATCH", `/programs/${ctx.program._id}`, ctx.A, { plan: { units: [...units, { title: "الوحدة الثالثة" }] } }));
    const again = await api("GET", `/programs/${ctx.program._id}`, ctx.A);
    assert.equal(again.json.data.planProgress.done, 1);
    assert.equal(again.json.data.planProgress.total, 3);
  });
});

describe("parent and student", () => {
  test("parent sees open programs and his children's enrollments; meeting link only for enrolled online", async () => {
    const res = await api("GET", "/parent/programs", ctx.P1);
    ok(res);
    assert.ok(res.json.data.open.some((p) => p._id === ctx.program._id));
    assert.ok(!res.json.data.open.some((p) => p._id === ctx.otherProgram._id), "draft program hidden");
    const ahmed = res.json.data.children.find((c) => c.fullName === "أحمد سامي");
    const enrollment = ahmed.enrollments.find((e) => e.program._id === ctx.program._id);
    assert.equal(enrollment.status, "enrolled");
    assert.equal(enrollment.group.meetingLink, LINK);
    assert.equal(JSON.stringify(res.json.data).includes("history"), false);
    const p2 = await api("GET", "/parent/programs", ctx.P2);
    const leila = p2.json.data.children.find((c) => c.fullName === "ليلى عمر").enrollments[0];
    assert.equal(leila.group.meetingLink, undefined, "in-person group has no link");
    assert.equal(JSON.stringify(p2.json.data).includes("أحمد سامي"), false, "no other family data");
  });

  test("parent registration request: ownership, duplicates, request info, reply, accept", async () => {
    const path = `/parent/programs/${ctx.program._id}/requests`;
    assert.equal((await api("POST", path, ctx.P1, { student: String(ctx.kids[2]._id) })).status, 404, "IDOR: another family's child");
    assert.equal((await api("POST", path, ctx.P1, { student: String(ctx.kids[0]._id) })).status, 409, "already enrolled");
    assert.equal((await api("POST", `/parent/programs/${ctx.otherProgram._id}/requests`, ctx.P1, { student: String(ctx.kids[1]._id) })).status, 404, "draft program closed");
    const res = await api("POST", path, ctx.P1, { student: String(ctx.kids[1]._id), note: "تحفظ جزء عم" });
    ok(res, 201);
    assert.equal(res.json.data.status, "requested");
    assert.equal((await api("POST", path, ctx.P1, { student: String(ctx.kids[1]._id) })).status, 409);
    const id = res.json.data._id;
    // ولي أمر آخر لا يستطيع إلغاء طلب ليس له
    assert.equal((await api("POST", `/parent/enrollments/${id}/cancel`, ctx.P2)).status, 404);
    const bulk = `/programs/${ctx.program._id}/enrollments/bulk`;
    assert.equal((await api("POST", bulk, ctx.A, { action: "request_info", ids: [id] })).status, 400, "message required");
    ok(await api("POST", bulk, ctx.A, { action: "request_info", ids: [id], message: "أرسل مستوى الحفظ الحالي" }));
    const view = await api("GET", "/parent/programs", ctx.P1);
    const sara = view.json.data.children.find((c) => c.fullName === "سارة سامي").enrollments[0];
    assert.equal(sara.status, "under_review");
    assert.equal(sara.adminMessage, "أرسل مستوى الحفظ الحالي");
    ok(await api("PATCH", `/parent/enrollments/${id}`, ctx.P1, { note: "تحفظ جزء عم وتبارك" }));
    assert.equal((await Enrollment.findById(id)).status, "requested");
    // البرنامج ممتلئ (4/4) → القبول يُرفض إلا بتجاوز
    const preview = await api("POST", bulk, ctx.A, { action: "accept", ids: [id], preview: true });
    assert.equal(preview.json.data.items[0].reason, "program_full");
    ok(await api("POST", bulk, ctx.A, { action: "accept", ids: [id], override: true }));
    assert.equal((await Enrollment.findById(id)).status, "awaiting_group");
    assert.equal((await api("POST", `/parent/enrollments/${id}/cancel`, ctx.P1)).status, 400, "cannot cancel after acceptance");
  });

  test("other roles cannot use parent endpoints; student sees only his programs", async () => {
    assert.equal((await api("GET", "/parent/programs", ctx.T1)).status, 403);
    assert.equal((await api("GET", "/student/programs", ctx.P1)).status, 403);
    const account = await api("POST", `/students/${ctx.kids[0]._id}/account`, ctx.A);
    ok(account, 201);
    const { login, password } = account.json.data.credentials;
    const session = await h.login(login, password);
    const changed = await api("PATCH", "/auth/change-password", session.token, { currentPassword: password, newPassword: "StudentPass123" });
    const token = changed.json.data.token;
    const mine = await api("GET", "/student/programs", token);
    ok(mine);
    const names = mine.json.data.map((item) => item.program.name).sort();
    assert.deepEqual(names, ["برنامج آخر", "برنامج التجويد المكثف"].sort());
    const online = mine.json.data.find((item) => item.program._id === ctx.program._id);
    assert.equal(online.group.meetingLink, LINK);
    const awaiting = mine.json.data.find((item) => item.program._id === ctx.otherProgram._id);
    assert.equal(awaiting.group, null);
    const homework = await api("GET", "/student/homework", token);
    ok(homework);
    assert.ok(JSON.stringify(homework.json.data).includes("الكافرون") || JSON.stringify(homework.json.data).includes("109"), "program homework visible to student");
    assert.equal((await api("GET", "/programs", token)).status, 403);
  });

  test("history is preserved when completing or withdrawing", async () => {
    const id = ctx.enrollmentIds["أحمد سامي"];
    ok(await api("POST", `/programs/${ctx.program._id}/enrollments/bulk`, ctx.A, { action: "complete", ids: [id] }));
    const done = await Enrollment.findById(id).lean();
    assert.equal(done.status, "completed");
    assert.equal(done.open, false);
    assert.ok(done.history.length >= 3);
    // مكتمل → يمكن التسجيل مرة أخرى (تسجيل جديد، القديم باقٍ)
    ok(await api("PATCH", `/programs/${ctx.program._id}`, ctx.A, { capacity: 10 }));
    ok(await api("POST", `/programs/${ctx.program._id}/enrollments`, ctx.A, { students: [String(ctx.kids[0]._id)] }), 201);
    assert.equal(await Enrollment.countDocuments({ student: ctx.kids[0]._id, program: ctx.program._id }), 2);
    // سجلات الجلسة السابقة باقية
    const profile = await api("GET", `/analytics/students/${ctx.kids[0]._id}`, ctx.T1);
    ok(profile);
  });
});

describe("overview and reports", () => {
  test("overview attention uses real data", async () => {
    const res = await api("GET", "/programs/overview", ctx.A);
    ok(res);
    const keys = res.json.data.attention.map((item) => item.key);
    assert.ok(keys.includes("awaiting"));
    assert.ok(!keys.includes("full_groups"), "no group is at capacity after completion");
    assert.ok(!keys.includes("no_link"), "online group has a link");
    assert.equal((await api("GET", "/programs/overview", ctx.T1)).status, 403);
  });

  test("report filters by program, group, teacher and enrollment status; scoped for teachers", async () => {
    const all = await api("GET", "/programs/report", ctx.A);
    ok(all);
    const g1 = all.json.data.groups.find((g) => g.name === "المجموعة الأولى");
    assert.equal(g1.sessions, 1);
    assert.equal(g1.attendanceRate, 50);
    const byGroup = await api("GET", `/programs/report?group=${ctx.g2._id}`, ctx.A);
    assert.deepEqual(byGroup.json.data.groups.map((g) => g.name), ["المجموعة الثانية"]);
    const byTeacher = await api("GET", `/programs/report?teacher=${ctx.t1._id}`, ctx.A);
    assert.deepEqual(byTeacher.json.data.groups.map((g) => g.name), ["المجموعة الأولى"]);
    const byStatus = await api("GET", `/programs/report?program=${ctx.program._id}&status=awaiting_group`, ctx.A);
    assert.equal(byStatus.json.data.totals.awaiting_group, 3);
    assert.equal(byStatus.json.data.totals.enrolled, 0);
    const t3 = await api("GET", "/programs/report", ctx.T3);
    assert.equal(t3.json.data.groups.length, 0);
    assert.equal((await api("GET", "/programs/report", ctx.P1)).status, 403);
  });
});
