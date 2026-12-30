// Phase 03: بوابة ولي الأمر، مركز التواصل، الإشعارات، حساب الطالب — بيانات وهمية فقط
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const Homework = require("../../models/homeworkModel");
const Notification = require("../../models/notificationModel");
const ParentRequest = require("../../models/requestModel");
const User = require("../../models/userModel");
const { today, addDays } = require("../../utils/dates");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

// الملف كله مبني على «اليوم» بتوقيت المركز؛ لو بدأ قبيل منتصف الليل ننتظر حتى يتغير اليوم
// بدل أن يعبر منتصف الليل أثناء التشغيل (كان يُفشل nextSessionDay بلا عيب في المنتج).
let TODAY = today();
async function awayFromMidnight() {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: process.env.CENTER_TIMEZONE || "Africa/Cairo", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  const left = 86400 - (get("hour") * 3600 + get("minute") * 60 + get("second"));
  if (left < 90) await new Promise((resolve) => setTimeout(resolve, (left + 2) * 1000));
  TODAY = today();
}
const INTERNAL = "ملاحظة داخلية سرية للمعلم";
const STAFF_NOTE = "ملاحظة داخلية للإدارة عن الطلب";
const ctx = {};
const api = (method, path, token, body) => h.api(method, path, { token, body });

async function completedSession(day, records) {
  const session = await api("POST", "/sessions", ctx.T1, { halaqa: String(ctx.hA._id), date: day });
  const id = session.json.data._id;
  for (const [student, body] of records) {
    const res = await api("PUT", `/sessions/${id}/students/${student._id}`, ctx.T1, body);
    assert.equal(res.status, 200, JSON.stringify(res.json));
  }
  return id;
}

before(async () => {
  await awayFromMidnight();
  await h.start();
  const admin = await h.createUser({ name: "مدير المرحلة الثالثة", phone: "01000000031", role: "admin" });
  const t1 = await h.createUser({ name: "معلم الحلقة", phone: "01100000031", role: "teacher" });
  const t2 = await h.createUser({ name: "معلم آخر", phone: "01100000032", role: "teacher" });
  const sup = await h.createUser({ name: "مشرف الحلقة", phone: "01100000033", role: "supervisor" });
  const sup2 = await h.createUser({ name: "مشرف آخر", phone: "01100000034", role: "supervisor" });
  const p1 = await h.createUser({ name: "ولي أمر أول", phone: "01200000031", role: "parent" });
  const p2 = await h.createUser({ name: "ولي أمر ثان", phone: "01200000032", role: "parent" });
  const pOff = await h.createUser({ name: "ولي أمر متوقف", phone: "01200000033", role: "parent", active: false });
  const hA = await Halaqa.create({ name: "حلقة النور", teacher: t1._id, supervisor: sup._id, days: [0, 1, 2, 3, 4, 5, 6] });
  const hB = await Halaqa.create({ name: "حلقة أخرى", teacher: t2._id, supervisor: sup2._id, days: [0, 1, 2, 3, 4, 5, 6] });
  const c1 = await Student.create({ fullName: "عمر أحمد", age: 9, gender: "male", parent: p1._id, halaqa: hA._id });
  const c2 = await Student.create({ fullName: "مريم أحمد", age: 7, gender: "female", parent: p1._id, halaqa: hA._id });
  const c3 = await Student.create({ fullName: "يوسف خالد", age: 10, gender: "male", parent: p2._id, halaqa: hB._id });
  const cOff = await Student.create({ fullName: "طالب متوقف", age: 10, gender: "male", parent: p1._id, active: false });
  const cOffParent = await Student.create({ fullName: "ابن ولي أمر متوقف", age: 8, gender: "male", parent: pOff._id, halaqa: hA._id });
  Object.assign(ctx, { admin, t1, t2, sup, sup2, p1, p2, pOff, hA, hB, c1, c2, c3, cOff, cOffParent });
  for (const [key, phone] of [["A", "01000000031"], ["T1", "01100000031"], ["S", "01100000033"], ["S2", "01100000034"], ["P1", "01200000031"], ["P2", "01200000032"]]) {
    ctx[key] = (await h.login(phone)).token;
  }

  // جلسة أمس مكتملة: عمر حفظ الكوثر كاملة (3 آيات) بتقييم ممتاز + واجب، مريم غائبة
  ctx.s1 = await completedSession(addDays(TODAY, -1), [
    [c1, { attendance: "present", memorization: { surah: 108, fromAyah: 1, toAyah: 3, grade: "excellent" }, review: { surah: 112, fromAyah: 1, toAyah: 4, grade: "good" }, overallGrade: "excellent", parentNote: "أداء رائع", teacherNotes: INTERNAL, homework: [{ type: "memorization", portion: { surah: 109, fromAyah: 1, toAyah: 6 }, dueDay: addDays(TODAY, 1) }] }],
    [c2, { attendance: "absent" }],
    [cOffParent, { attendance: "present" }],
  ]);
  ctx.completeRes = await api("PATCH", `/sessions/${ctx.s1}`, ctx.T1, { status: "completed" });
  // جلسة اليوم مفتوحة (لم يُنهها المعلم): لا تظهر لولي الأمر ولا ترسل إشعارات
  ctx.sOpen = await completedSession(TODAY, [[c1, { attendance: "present", memorization: { surah: 109, fromAyah: 1, toAyah: 2 }, homework: [{ type: "review", portion: { surah: 1, fromAyah: 1, toAyah: 7 }, dueDay: addDays(TODAY, 2) }] }]]);
});

describe("parent portal", () => {
  test("dashboard lists only own active children with alerts and no internal notes", async () => {
    assert.equal(ctx.completeRes.status, 200);
    const res = await api("GET", "/parent/dashboard", ctx.P1);
    assert.equal(res.status, 200);
    const names = res.json.data.children.map((child) => child.name).sort();
    assert.deepEqual(names, ["عمر أحمد", "مريم أحمد"].sort());
    const maryam = res.json.data.children.find((child) => child.name === "مريم أحمد");
    assert.ok(maryam.overview.alerts.some((alert) => alert.key === "absence"));
    const omar = res.json.data.children.find((child) => child.name === "عمر أحمد");
    assert.ok(omar.overview.alerts.some((alert) => alert.key === "dueSoon"));
    assert.equal(omar.overview.homework.pending.length, 1, "open-session homework hidden");
    assert.ok(!JSON.stringify(res.json).includes(INTERNAL));
    assert.deepEqual(res.json.data.requests.recent, []);
  });

  test("child isolation: other family, inactive child and bad ids are rejected", async () => {
    for (const path of ["attendance", "homework", "report", "progress"]) {
      assert.equal((await api("GET", `/parent/children/${ctx.c3._id}/${path}`, ctx.P1)).status, 404, `${path} of another family`);
      assert.equal((await api("GET", `/parent/children/${ctx.cOff._id}/${path}`, ctx.P1)).status, 404, `${path} of inactive child`);
      assert.equal((await api("GET", `/parent/children/${ctx.c1._id}/${path}`, ctx.P2)).status, 404);
    }
    assert.equal((await api("GET", "/parent/children/not-an-id/report", ctx.P1)).status, 400);
    assert.equal((await api("GET", `/parent/children/${ctx.c1._id}/report`, ctx.T1)).status, 403, "teacher cannot use parent API");
  });

  test("attendance shows completed sessions only and flags sessions in progress", async () => {
    const res = await api("GET", `/parent/children/${ctx.c1._id}/attendance`, ctx.P1);
    assert.equal(res.status, 200);
    assert.equal(res.json.data.records.length, 1);
    assert.equal(res.json.data.summary.present, 1);
    assert.equal(res.json.data.pendingSessions, 1);
    const maryam = await api("GET", `/parent/children/${ctx.c2._id}/attendance`, ctx.P1);
    assert.equal(maryam.json.data.summary.absent, 1);
  });

  test("report: real data, parent notes only, insufficient period message", async () => {
    const res = await api("GET", `/parent/children/${ctx.c1._id}/report?period=week`, ctx.P1);
    assert.equal(res.status, 200);
    const report = res.json.data;
    assert.equal(report.insufficient, false);
    assert.equal(report.memorization.items[0].text, "الكوثر من 1 إلى 3");
    assert.deepEqual(report.notes.map((n) => n.note), ["أداء رائع"]);
    assert.ok(!JSON.stringify(report).includes(INTERNAL));
    const empty = await api("GET", `/parent/children/${ctx.c1._id}/report?from=2020-01-01&to=2020-01-31`, ctx.P1);
    assert.equal(empty.json.data.insufficient, true);
    assert.equal(empty.json.data.homework, null);
  });

  test("progress: surah coverage and achievements from recorded data", async () => {
    const res = await api("GET", `/parent/children/${ctx.c1._id}/progress`, ctx.P1);
    const kawthar = res.json.data.surahs.find((item) => item.surah === 108);
    assert.equal(kawthar.recordedAyahs, 3);
    assert.equal(kawthar.complete, true);
    assert.equal(res.json.data.achievements[0].text, "أتم حفظ سورة الكوثر");
    assert.ok(!res.json.data.surahs.some((item) => item.surah === 109), "open session not counted");
  });

  test("homework: history, self-report without touching teacher status", async () => {
    const res = await api("GET", `/parent/children/${ctx.c1._id}/homework`, ctx.P1);
    assert.equal(res.json.data.current.length, 1);
    const hw = res.json.data.current[0];
    assert.equal((await api("POST", `/parent/homework/${hw.id}/done`, ctx.P2, { done: true })).status, 404, "other family");
    const done = await api("POST", `/parent/homework/${hw.id}/done`, ctx.P1, { done: true });
    assert.equal(done.status, 200);
    assert.equal(done.json.data.status, "pending");
    assert.equal(done.json.data.selfDoneBy, "parent");
    const openHw = await Homework.findOne({ session: ctx.sOpen });
    assert.equal((await api("POST", `/parent/homework/${openHw._id}/done`, ctx.P1, {})).status, 404, "unpublished homework");
    // بعد متابعة المعلم لا يمكن تغيير الإبلاغ
    await api("PATCH", `/homework/${hw.id}`, ctx.T1, { status: "done" });
    assert.equal((await api("POST", `/parent/homework/${hw.id}/done`, ctx.P1, { done: false })).status, 409);
    const after = await api("GET", `/parent/children/${ctx.c1._id}/homework`, ctx.P1);
    assert.equal(after.json.data.current.length, 0);
    assert.equal(after.json.data.history[0].status, "done", "completed homework stays in history");
  });
});

describe("notifications", () => {
  test("session completion notifies parents once, skips inactive accounts and internal notes", async () => {
    const p1 = await Notification.find({ user: ctx.p1._id }).lean();
    assert.deepEqual(p1.map((n) => n.key.split(":")[0]).sort(), ["absence", "arrival", "followup", "homework"]);
    assert.ok(p1.some((n) => n.type === "absence" && n.title.includes("مريم")));
    assert.ok(!JSON.stringify(p1).includes(INTERNAL));
    assert.equal(await Notification.countDocuments({ user: ctx.pOff._id }), 0, "inactive parent");
    // إعادة فتح الجلسة وإنهاؤها لا تكرر الإشعارات
    const before = await Notification.countDocuments({ user: ctx.p1._id });
    await api("PATCH", `/sessions/${ctx.s1}`, ctx.T1, { status: "open" });
    await api("PATCH", `/sessions/${ctx.s1}`, ctx.T1, { status: "completed" });
    assert.equal(await Notification.countDocuments({ user: ctx.p1._id }), before);
  });

  test("list, unread count, ownership and read states", async () => {
    const list = await api("GET", "/notifications?limit=2", ctx.P1);
    assert.equal(list.status, 200);
    assert.equal(list.json.data.length, 2);
    assert.ok(list.json.total >= 3);
    const unread = (await api("GET", "/notifications/unread-count", ctx.P1)).json.data.unread;
    assert.equal(unread, list.json.unread);
    const id = list.json.data[0].id;
    assert.equal((await api("PATCH", `/notifications/${id}/read`, ctx.P2)).status, 404, "not owner");
    assert.equal((await api("PATCH", `/notifications/${id}/read`, ctx.P1)).json.data.read, true);
    assert.equal((await api("GET", "/notifications/unread-count", ctx.P1)).json.data.unread, unread - 1);
    await api("POST", "/notifications/read-all", ctx.P1);
    assert.equal((await api("GET", "/notifications/unread-count", ctx.P1)).json.data.unread, 0);
    assert.equal((await api("GET", "/notifications", ctx.P2)).json.data.some((n) => n.id === id), false);
  });

  test("announcement: admin only, reaches active parents of the chosen halaqa", async () => {
    assert.equal((await api("POST", "/notifications/announce", ctx.P1, { title: "x", body: "y" })).status, 403);
    assert.equal((await api("POST", "/notifications/announce", ctx.S, { title: "x", body: "y" })).status, 403);
    const res = await api("POST", "/notifications/announce", ctx.A, { title: "إجازة الحلقة", body: "لا توجد حلقة يوم الجمعة القادم", halaqa: String(ctx.hA._id) });
    assert.equal(res.status, 201);
    assert.equal(res.json.data.recipients, 1, "p1 only (pOff inactive, p2 other halaqa)");
    const dash = await api("GET", "/parent/dashboard", ctx.P1);
    assert.equal(dash.json.data.announcements[0].title, "إجازة الحلقة");
    assert.equal(await Notification.countDocuments({ user: ctx.p2._id, type: "announcement" }), 0);
  });
});

describe("communication center", () => {
  test("parent creates requests; double submit does not duplicate", async () => {
    const body = { type: "inquiry", subject: "موعد الاختبار", body: "متى موعد اختبار نهاية الشهر؟", clientKey: "key-inquiry-0001" };
    const [a, b] = await Promise.all([api("POST", "/requests", ctx.P1, body), api("POST", "/requests", ctx.P1, body)]);
    assert.ok([200, 201].includes(a.status) && [200, 201].includes(b.status));
    assert.equal(await ParentRequest.countDocuments({ parent: ctx.p1._id }), 1);
    ctx.r1 = a.json.data.id;
    assert.equal((await api("POST", "/requests", ctx.P1, { type: "student_issue", subject: "x", body: "y" })).status, 400, "student required");
    assert.equal((await api("POST", "/requests", ctx.P1, { type: "student_issue", student: String(ctx.c3._id), subject: "x", body: "y" })).status, 404, "other family child");
    assert.equal((await api("POST", "/requests", ctx.P1, { type: "bad", subject: "x", body: "y" })).status, 400);
    assert.equal((await api("POST", "/requests", ctx.A, body)).status, 403);
    const issue = await api("POST", "/requests", ctx.P1, { type: "student_issue", student: String(ctx.c1._id), subject: "صعوبة في المراجعة", body: "ابني يجد صعوبة في مراجعة جزء عم" });
    assert.equal(issue.status, 201);
    ctx.r2 = issue.json.data.id;
    const complaint = await api("POST", "/requests", ctx.P1, { type: "complaint", student: String(ctx.c1._id), subject: "شكوى إدارية", body: "تفاصيل الشكوى" });
    ctx.r3 = complaint.json.data.id;
    const other = await api("POST", "/requests", ctx.P2, { type: "inquiry", subject: "سؤال", body: "سؤال من أسرة أخرى" });
    ctx.rOther = other.json.data.id;
    assert.equal(await Notification.countDocuments({ user: ctx.admin._id, type: "request_new" }), 4);
    assert.equal(await Notification.countDocuments({ user: ctx.sup._id, type: "request_new" }), 1, "supervisor notified for educational request in scope only");
  });

  test("request ownership: parents only see their own", async () => {
    assert.equal((await api("GET", `/requests/${ctx.rOther}`, ctx.P1)).status, 404);
    assert.equal((await api("POST", `/requests/${ctx.rOther}/messages`, ctx.P1, { body: "تدخل" })).status, 404);
    const list = await api("GET", "/requests", ctx.P1);
    assert.equal(list.json.total, 3);
    assert.equal((await api("GET", "/requests", ctx.T1)).status, 403, "teachers have no inbox");
  });

  test("admin inbox: filters, reply, internal note privacy, notifications", async () => {
    const inbox = await api("GET", "/requests?view=new", ctx.A);
    assert.equal(inbox.json.total, 4);
    assert.equal(inbox.json.counts.new, 4);
    assert.equal(inbox.json.data[0].parent.phone !== undefined, true);
    assert.equal((await api("GET", "/requests?q=صعوبة", ctx.A)).json.total, 1);
    const num = (await ParentRequest.findById(ctx.r1)).number;
    assert.equal((await api("GET", `/requests?q=%23${num}`, ctx.A)).json.data[0].id, ctx.r1);

    assert.equal((await api("POST", `/requests/${ctx.r1}/messages`, ctx.A, { body: STAFF_NOTE, internal: true })).status, 201);
    const reply = await api("POST", `/requests/${ctx.r1}/messages`, ctx.A, { body: "الاختبار يوم الخميس القادم", status: "awaiting_parent" });
    assert.equal(reply.status, 201);
    assert.equal(reply.json.data.status, "awaiting_parent");

    const parentView = await api("GET", `/requests/${ctx.r1}`, ctx.P1);
    assert.equal(parentView.json.data.request.status, "awaiting_parent");
    const bodies = parentView.json.data.messages.items.map((m) => m.body);
    assert.deepEqual(bodies, ["متى موعد اختبار نهاية الشهر؟", "الاختبار يوم الخميس القادم"]);
    assert.ok(!JSON.stringify(parentView.json).includes(STAFF_NOTE), "internal note hidden");
    assert.ok(!JSON.stringify(parentView.json).includes(ctx.admin.name), "staff names hidden from parent");
    assert.equal(parentView.json.data.messages.items[1].author, "إدارة المركز");
    const older = await api("GET", `/requests/${ctx.r1}/messages`, ctx.P1);
    assert.ok(!JSON.stringify(older.json).includes(STAFF_NOTE));
    const staffView = await api("GET", `/requests/${ctx.r1}`, ctx.A);
    assert.ok(staffView.json.data.messages.items.some((m) => m.internal && m.body === STAFF_NOTE));
    const notes = await Notification.find({ user: ctx.p1._id, type: "request_reply" }).lean();
    assert.equal(notes.length, 1);
    assert.ok(!JSON.stringify(notes).includes(STAFF_NOTE));
    const dash = await api("GET", "/parent/dashboard", ctx.P1);
    assert.equal(dash.json.data.requests.awaiting, 1);

    // رد ولي الأمر يعيد الطلب للمراجعة ويُبلغ الإدارة
    const answer = await api("POST", `/requests/${ctx.r1}/messages`, ctx.P1, { body: "شكرًا، وما المقرر؟" });
    assert.equal(answer.json.data.status, "in_review");
    assert.equal(await Notification.countDocuments({ user: ctx.admin._id, type: "request_parent_reply" }), 1);
  });

  test("status changes keep history; closing is explicit; reopen preserves history", async () => {
    assert.equal((await api("PATCH", `/requests/${ctx.r1}`, ctx.A, { status: "closed" })).status, 400, "status change cannot close");
    const conflict = await api("PATCH", `/requests/${ctx.r1}`, ctx.A, { status: "resolved", expectedStatus: "new" });
    assert.equal(conflict.status, 409, "stale status");
    const resolved = await api("PATCH", `/requests/${ctx.r1}`, ctx.A, { status: "resolved", assignee: String(ctx.sup._id) });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.json.data.assignee.name, ctx.sup.name);
    assert.equal((await api("POST", `/requests/${ctx.r1}/close`, ctx.S)).status, 403, "supervisor cannot close");
    assert.equal((await api("POST", `/requests/${ctx.r1}/close`, ctx.A)).status, 200);
    assert.equal((await api("POST", `/requests/${ctx.r1}/close`, ctx.A)).status, 409);
    assert.equal((await api("POST", `/requests/${ctx.r1}/messages`, ctx.P1, { body: "رد بعد الإغلاق" })).status, 409);
    assert.equal((await api("POST", `/requests/${ctx.r1}/reopen`, ctx.A)).status, 200);
    const detail = await api("GET", `/requests/${ctx.r1}`, ctx.A);
    const actions = detail.json.data.history.map((row) => row.action);
    assert.deepEqual(actions, ["created", "reply", "parent_reply", "status", "assign", "close", "reopen"]);
    assert.equal(detail.json.data.request.reopenCount, 1);
    const parentHistory = (await api("GET", `/requests/${ctx.r1}`, ctx.P1)).json.data.history;
    assert.ok(!parentHistory.some((row) => row.action === "assign" || row.by), "parent sees status timeline only");
    assert.equal(await ParentRequest.countDocuments({}), 4, "nothing deleted");
  });

  test("supervisor scope: educational requests of own halaqas + assigned only", async () => {
    const list = await api("GET", "/requests", ctx.S);
    const ids = list.json.data.map((r) => r.id).sort();
    assert.deepEqual(ids, [ctx.r1, ctx.r2].sort(), "student_issue in scope + assigned r1; not the complaint");
    assert.equal(list.json.data[0].parent.phone, undefined, "no parent phone for supervisors");
    assert.equal((await api("GET", `/requests/${ctx.r3}`, ctx.S)).status, 404, "complaint stays with admin");
    assert.equal((await api("GET", `/requests/${ctx.r2}`, ctx.S2)).status, 404, "other supervisor");
    assert.equal((await api("PATCH", `/requests/${ctx.r2}`, ctx.S, { assignee: String(ctx.sup._id) })).status, 403);
    assert.equal((await api("POST", `/requests/${ctx.r2}/messages`, ctx.S, { body: "سنتابع مع المعلم" })).status, 201);
    // نقل الطالب لحلقة أخرى يسحب وصول المشرف فورًا
    await Student.updateOne({ _id: ctx.c1._id }, { halaqa: ctx.hB._id });
    assert.equal((await api("GET", `/requests/${ctx.r2}`, ctx.S)).status, 404);
    assert.equal((await api("GET", `/requests/${ctx.r2}`, ctx.S2)).status, 200);
    await Student.updateOne({ _id: ctx.c1._id }, { halaqa: ctx.hA._id });
  });
});

describe("student accounts", () => {
  test("admin creates the account; student logs in with code and must change password", async () => {
    assert.equal((await api("POST", `/students/${ctx.c1._id}/account`, ctx.T1)).status, 403);
    assert.equal((await api("POST", `/students/${ctx.c1._id}/account`, ctx.P1)).status, 403);
    const res = await api("POST", `/students/${ctx.c1._id}/account`, ctx.A);
    assert.equal(res.status, 201);
    const { login, password } = res.json.data.credentials;
    assert.match(login, /^9\d{7}$/);
    const session = await h.login(login, password);
    assert.ok(session.token);
    assert.equal(session.user.role, "student");
    assert.equal((await api("GET", "/student/home", session.token)).status, 403, "temporary password must be changed first");
    const changed = await api("PATCH", "/auth/change-password", session.token, { currentPassword: password, newPassword: "StudentPass123" });
    assert.equal(changed.status, 200);
    ctx.ST = changed.json.data.token;
    ctx.studentLogin = login;
    const status = await api("GET", `/students/${ctx.c1._id}/account`, ctx.A);
    assert.equal(status.json.data.passwordChangeRequired, false);
  });

  test("student sees only own data, no internal or parent notes", async () => {
    const home = await api("GET", "/student/home", ctx.ST);
    assert.equal(home.status, 200);
    assert.equal(home.json.data.student.halaqa, "حلقة النور");
    assert.equal(home.json.data.student.nextSessionDay, TODAY);
    assert.ok(home.json.data.lastFollowUp.memorization);
    assert.equal(home.json.data.lastFollowUp.parentNote, undefined);
    const text = JSON.stringify(home.json);
    assert.ok(!text.includes(INTERNAL) && !text.includes("أداء رائع"));
    assert.equal((await api("GET", "/student/progress", ctx.ST)).json.data.achievements.length, 1);
    assert.equal((await api("GET", "/student/report", ctx.ST)).status, 404);
    for (const [method, path] of [["GET", "/students"], ["GET", `/students/${ctx.c2._id}`], ["GET", `/students/${ctx.c1._id}/follow-ups`], ["GET", "/parent/dashboard"], ["GET", "/requests"], ["PUT", `/sessions/${ctx.s1}/students/${ctx.c1._id}`], ["PATCH", "/homework/000000000000000000000000"], ["GET", "/admin/overview"], ["PATCH", "/auth/me"]]) {
      const body = method === "GET" ? undefined : { attendance: "present", status: "done", name: "اسم جديد" };
      assert.equal((await api(method, path, ctx.ST, body)).status, 403, `${method} ${path}`);
    }
  });

  test("student can self-report own homework only", async () => {
    const res = await api("POST", `/sessions/${ctx.s1}/homework`, ctx.T1, { students: [String(ctx.c1._id), String(ctx.c2._id)], homework: { type: "review", description: "مراجعة سورة الكافرون", dueDay: addDays(TODAY, 3) } });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const own = await Homework.findOne({ student: ctx.c1._id, type: "review", session: ctx.s1 });
    const sibling = await Homework.findOne({ student: ctx.c2._id, type: "review", session: ctx.s1 });
    assert.equal((await api("POST", `/student/homework/${sibling._id}/done`, ctx.ST, {})).status, 404, "sibling homework");
    const done = await api("POST", `/student/homework/${own._id}/done`, ctx.ST, {});
    assert.equal(done.json.data.selfDoneBy, "student");
    assert.equal((await Homework.findById(own._id)).status, "pending");
  });

  test("disabling the account revokes access immediately", async () => {
    assert.equal((await api("PATCH", `/students/${ctx.c1._id}/account`, ctx.A, { active: false })).status, 200);
    assert.equal((await api("GET", "/student/home", ctx.ST)).status, 401);
    const relogin = await h.api("POST", "/auth/login", { body: { phone: ctx.studentLogin, password: "StudentPass123" }, ip: h.nextIp() });
    assert.equal(relogin.status, 403);
  });
});

describe("account", () => {
  test("parent updates own name only; phone and relationships stay admin-managed", async () => {
    const res = await api("PATCH", "/auth/me", ctx.P2, { name: "ولي أمر ثان معدل", phone: "01299999999", role: "admin" });
    assert.equal(res.status, 200);
    const user = await User.findById(ctx.p2._id);
    assert.equal(user.name, "ولي أمر ثان معدل");
    assert.equal(user.phone, "01200000032");
    assert.equal(user.role, "parent");
    assert.equal((await api("PATCH", "/auth/me", ctx.P2, { name: "ab" })).status, 400);
  });
});
