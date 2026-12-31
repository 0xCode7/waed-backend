// الإصدار النهائي: فحص المرفقات، التنظيف، التذكيرات المجدولة، تصدير التقارير، غرف البرامج، Web Push — بيانات وهمية فقط
const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const https = require("https");
const { execFileSync } = require("child_process");

const UPLOADS = fs.mkdtempSync(path.join(os.tmpdir(), "waed-final-test-"));
process.env.UPLOAD_DIR = UPLOADS;

// ===== clamd وهمي ببروتوكول INSTREAM الحقيقي =====
const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
const clam = { mode: "ok", scans: 0 };
const clamd = net.createServer((socket) => {
  let buf = Buffer.alloc(0);
  let header = false;
  const chunks = [];
  socket.on("data", (data) => {
    buf = Buffer.concat([buf, data]);
    if (!header) {
      const end = buf.indexOf(0);
      if (end < 0) return;
      header = true;
      buf = buf.subarray(end + 1);
    }
    while (buf.length >= 4) {
      const size = buf.readUInt32BE(0);
      if (size === 0) {
        clam.scans += 1;
        const content = Buffer.concat(chunks).toString("latin1");
        if (clam.mode === "fail") { socket.destroy(); return; }
        socket.end(content.includes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE") ? "stream: Eicar-Test-Signature FOUND\0" : "stream: OK\0");
        return;
      }
      if (buf.length < 4 + size) return;
      chunks.push(buf.subarray(4, 4 + size));
      buf = buf.subarray(4 + size);
    }
  });
  socket.on("error", () => {});
});

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const webpush = require("web-push");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const HalaqaReport = require("../../models/halaqaReportModel");
const Homework = require("../../models/homeworkModel");
const Attachment = require("../../models/attachmentModel");
const Message = require("../../models/messageModel");
const Notification = require("../../models/notificationModel");
const PushSubscription = require("../../models/pushSubscriptionModel");
const JobRun = require("../../models/jobRunModel");
const AuditLog = require("../../models/auditLogModel");
const Conversation = require("../../models/conversationModel");
const FollowUp = require("../../models/studentFollowUpModel");
const h = require("../support/testServer");
const scanner = require("../../utils/attachmentScan");
const cleanup = require("../../utils/uploadCleanup");
const reminders = require("../../utils/reminders");
const jobs = require("../../utils/jobs");
const scheduler = require("../../utils/scheduler");
const { today, addDays } = require("../../utils/dates");

const api = (method, p, token, body) => h.api(method, p, { token, body });
const ok = (res, status = 200) => assert.equal(res.status, status, JSON.stringify(res.json));
const base = () => `http://127.0.0.1:${h.port()}/api`;
const ctx = {};
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
const INFECTED_PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from(EICAR), Buffer.alloc(50)]);
const INTERNAL = "ملاحظة-داخلية-سرية-للمعلم";

async function upload(token, conversationId, buffer, name = "ملف.png") {
  const response = await fetch(`${base()}/chat/conversations/${conversationId}/attachments`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream", "X-Forwarded-For": "10.251.0.1", "X-File-Name": encodeURIComponent(name) },
    body: buffer,
  });
  return { status: response.status, json: await response.json().catch(() => ({})) };
}
async function download(token, id) {
  const response = await fetch(`${base()}/chat/attachments/${id}`, { headers: { Authorization: `Bearer ${token}`, "X-Forwarded-For": "10.251.0.2" } });
  return { status: response.status, json: response.headers.get("content-type")?.includes("json") ? await response.json() : null };
}

before(async () => {
  await new Promise((resolve) => clamd.listen(0, "127.0.0.1", resolve));
  process.env.CLAMAV_HOST = "127.0.0.1";
  process.env.CLAMAV_PORT = String(clamd.address().port);
  await h.start();
  const admin = await h.createUser({ name: "مدير الإصدار", phone: "01000000061", role: "admin" });
  const t1 = await h.createUser({ name: "معلم الحلقة", phone: "01100000061", role: "teacher" });
  const t2 = await h.createUser({ name: "معلم آخر", phone: "01100000062", role: "teacher" });
  const sup = await h.createUser({ name: "مشرف البرنامج", phone: "01100000063", role: "supervisor" });
  const sup2 = await h.createUser({ name: "مشرف خارجي", phone: "01100000064", role: "supervisor" });
  const p1 = await h.createUser({ name: "ولي أمر أول", phone: "01200000061", role: "parent" });
  const p2 = await h.createUser({ name: "ولي أمر ثان", phone: "01200000062", role: "parent" });
  const p3 = await h.createUser({ name: "ولي أمر موقوف", phone: "01200000063", role: "parent" });
  Object.assign(ctx, { admin, t1, t2, sup, sup2, p1, p2, p3 });
  for (const [key, phone] of [["A", "01000000061"], ["T1", "01100000061"], ["T2", "01100000062"], ["S", "01100000063"], ["S2", "01100000064"], ["P1", "01200000061"], ["P2", "01200000062"], ["P3", "01200000063"]]) {
    ctx[key] = (await h.login(phone)).token;
  }
  const hRes = await api("POST", "/halaqas", ctx.A, { name: "حلقة الإصدار", teacher: String(t1._id), supervisor: String(sup._id), days: [0, 1, 2, 3, 4, 5, 6] });
  ok(hRes, 201);
  ctx.h1 = hRes.json.data._id;
  const kids = await Student.create([
    { fullName: "سالم الأول", age: 10, gender: "male", parent: p1._id, halaqa: ctx.h1 },
    { fullName: "مازن الثاني", age: 9, gender: "male", parent: p2._id },
    { fullName: "رامي الموقوف", age: 9, gender: "male", parent: p3._id, halaqa: ctx.h1 },
  ]);
  ctx.kids = kids;
  const account = await api("POST", `/students/${kids[0]._id}/account`, ctx.A);
  const { login, password } = account.json.data.credentials;
  const first = await h.login(login, password);
  ok(await api("PATCH", "/auth/change-password", first.token, { currentPassword: password, newPassword: "StudentFinal123" }));
  ctx.ST = (await h.login(login, "StudentFinal123")).token;
  ctx.studentUser = (await Student.findById(kids[0]._id).lean()).userAccount;
  ctx.room = String((await Conversation.findOne({ type: "halaqa", halaqa: ctx.h1 }).lean())._id);
  // جلسة منشورة + متابعة فيها ملاحظة داخلية + واجبات
  const todayDay = today();
  const session = await HalaqaReport.create({ halaqa: ctx.h1, teacher: t1._id, date: new Date(), day: todayDay, status: "completed" });
  await FollowUp.create({ report: session._id, student: kids[0]._id, attendance: "present", memorization: { surah: 78, fromAyah: 1, toAyah: 10, grade: "very_good", mistakes: 2 }, overallGrade: "excellent", parentNote: "أحسن اليوم", teacherNotes: INTERNAL, recordedBy: t1._id });
  const tomorrow = addDays(todayDay, 1);
  ctx.hwDue = await Homework.create({ student: kids[0]._id, halaqa: ctx.h1, session: session._id, assignedBy: t1._id, type: "memorization", portion: { surah: 78, fromAyah: 11, toAyah: 20 }, dueDay: tomorrow });
  ctx.hwDone = await Homework.create({ student: kids[0]._id, halaqa: ctx.h1, session: session._id, assignedBy: t1._id, type: "review", description: "مراجعة الجزء", dueDay: tomorrow, status: "done" });
  ctx.hwSelf = await Homework.create({ student: kids[0]._id, halaqa: ctx.h1, session: session._id, assignedBy: t1._id, type: "other", description: "تلاوة", dueDay: tomorrow, selfDoneAt: new Date(), selfDoneBy: "parent" });
  ctx.hwSuspended = await Homework.create({ student: kids[2]._id, halaqa: ctx.h1, session: session._id, assignedBy: t1._id, type: "memorization", portion: { surah: 1, fromAyah: 1, toAyah: 7 }, dueDay: tomorrow });
  ok(await api("PATCH", `/users/${p3._id}`, ctx.A, { active: false }));
});

after(async () => {
  await scanner.idle();
  await h.stop();
  clamd.close();
  fs.rmSync(UPLOADS, { recursive: true, force: true });
});

describe("final release", { concurrency: false }, () => {
  describe("virus scanning", () => {
    test("upload is pending (locked) until clean, then downloadable", async () => {
      const up = await upload(ctx.P1, ctx.room, PNG);
      ok(up, 201);
      assert.equal(up.json.data.scanStatus, "pending");
      ctx.clean = up.json.data.id;
      await scanner.idle();
      const doc = await Attachment.findById(ctx.clean).lean();
      assert.equal(doc.scanStatus, "clean");
      assert.equal(doc.scanEngine, "clamd");
      assert.equal((await download(ctx.P1, ctx.clean)).status, 200);
    });

    test("pending blocks download with clear code", async () => {
      clam.mode = "hold";
      const doc = await Attachment.create({ conversation: ctx.room, uploader: ctx.p1._id, kind: "image", mime: "image/png", size: 10, name: "x.png", storageKey: "a".repeat(48) });
      const res = await download(ctx.P1, doc._id);
      assert.equal(res.status, 409);
      assert.equal(res.json.code, "SCAN_PENDING");
      clam.mode = "ok";
      await Attachment.deleteOne({ _id: doc._id });
    });

    test("infected file is blocked, removed from disk and cannot be sent", async () => {
      const up = await upload(ctx.P1, ctx.room, INFECTED_PDF, "ملف.pdf");
      ok(up, 201);
      await scanner.idle();
      const doc = await Attachment.findById(up.json.data.id).lean();
      assert.equal(doc.scanStatus, "infected");
      assert.match(doc.scanResult, /Eicar/);
      assert.ok(doc.purgedAt);
      assert.equal(fs.existsSync(path.join(UPLOADS, doc.storageKey.slice(0, 2), doc.storageKey)), false, "file removed from disk");
      const dl = await download(ctx.P1, doc._id);
      assert.equal(dl.status, 410);
      assert.equal(dl.json.code, "SCAN_INFECTED");
      const sendRes = await api("POST", `/chat/conversations/${ctx.room}/messages`, ctx.P1, { attachmentId: String(doc._id) });
      assert.equal(sendRes.status, 400);
    });

    test("scanner failure is never treated as clean; retry later succeeds", async () => {
      clam.mode = "fail";
      const up = await upload(ctx.P1, ctx.room, PNG);
      await scanner.idle();
      let doc = await Attachment.findById(up.json.data.id).lean();
      assert.equal(doc.scanStatus, "failed");
      const dl = await download(ctx.P1, doc._id);
      assert.equal(dl.status, 409);
      assert.equal(dl.json.code, "SCAN_FAILED");
      clam.mode = "ok";
      await Attachment.collection.updateOne({ _id: doc._id }, { $set: { createdAt: new Date(Date.now() - 60000) } });
      assert.ok((await scanner.retryPending()) >= 1);
      await scanner.idle();
      doc = await Attachment.findById(doc._id).lean();
      assert.equal(doc.scanStatus, "clean");
      assert.equal(doc.scanAttempts, 2);
    });

    test("legacy attachments without scan status are scanned automatically", async () => {
      const up = await upload(ctx.P1, ctx.room, PNG);
      await scanner.idle();
      await Attachment.collection.updateOne({ _id: new (require("mongoose").Types.ObjectId)(String(up.json.data.id)) }, { $unset: { scanStatus: "", scanAttempts: "" }, $set: { createdAt: new Date(Date.now() - 60000) } });
      assert.equal((await download(ctx.P1, up.json.data.id)).status, 409);
      await scanner.retryPending();
      await scanner.idle();
      assert.equal((await Attachment.findById(up.json.data.id).lean()).scanStatus, "clean");
    });
  });

  describe("upload cleanup", () => {
    test("dry run plans only; apply removes unsent/orphan/temp but never sent attachments", async () => {
      const old = new Date(Date.now() - 48 * 3600 * 1000);
      // مرسل وقديم: لا يُمس
      const sentUp = await upload(ctx.P1, ctx.room, PNG);
      await scanner.idle();
      ok(await api("POST", `/chat/conversations/${ctx.room}/messages`, ctx.P1, { attachmentId: sentUp.json.data.id }), 201);
      // غير مرسل وقديم
      const unsentUp = await upload(ctx.P1, ctx.room, PNG);
      await scanner.idle();
      for (const id of [sentUp.json.data.id, unsentUp.json.data.id]) {
        await Attachment.collection.updateOne({ _id: new (require("mongoose").Types.ObjectId)(String(id)) }, { $set: { createdAt: old } });
      }
      // قيد الفحص وقديم: لا يُمس
      const pendingDoc = await Attachment.create({ conversation: ctx.room, uploader: ctx.p1._id, kind: "image", mime: "image/png", size: 1, name: "p.png", storageKey: "b".repeat(48), scanStatus: "pending" });
      await Attachment.collection.updateOne({ _id: pendingDoc._id }, { $set: { createdAt: old } });
      // يتيم قديم + يتيم حديث + مؤقت قديم
      const orphanKey = "c".repeat(48);
      const freshOrphan = "d".repeat(48);
      fs.mkdirSync(path.join(UPLOADS, "cc"), { recursive: true });
      fs.mkdirSync(path.join(UPLOADS, "dd"), { recursive: true });
      fs.writeFileSync(path.join(UPLOADS, "cc", orphanKey), "orphan");
      fs.writeFileSync(path.join(UPLOADS, "dd", freshOrphan), "fresh");
      fs.writeFileSync(path.join(UPLOADS, "cc", `.tmp-${"e".repeat(48)}`), "partial");
      const oldTime = old.getTime() / 1000;
      fs.utimesSync(path.join(UPLOADS, "cc", orphanKey), oldTime, oldTime);
      fs.utimesSync(path.join(UPLOADS, "cc", `.tmp-${"e".repeat(48)}`), oldTime, oldTime);

      const dry = await cleanup.run({ apply: false });
      assert.equal(dry.mode, "dry-run");
      assert.deepEqual(dry.plan.unsent, [String(unsentUp.json.data.id)]);
      assert.deepEqual(dry.plan.orphans, [orphanKey]);
      assert.equal(dry.plan.temps, 1);
      assert.ok(fs.existsSync(path.join(UPLOADS, "cc", orphanKey)), "dry run deletes nothing");

      const applied = await cleanup.run({ apply: true });
      assert.equal(applied.removed, 3);
      const sentDoc = await Attachment.findById(sentUp.json.data.id).lean();
      const unsentDoc = await Attachment.findById(unsentUp.json.data.id).lean();
      assert.equal(sentDoc.purgedAt, null);
      assert.ok(fs.existsSync(path.join(UPLOADS, sentDoc.storageKey.slice(0, 2), sentDoc.storageKey)), "sent attachment file kept");
      assert.equal((await download(ctx.P2 ? ctx.P1 : ctx.P1, sentDoc._id)).status, 200);
      assert.equal(unsentDoc.purgeReason, "unsent");
      assert.ok(!fs.existsSync(path.join(UPLOADS, unsentDoc.storageKey.slice(0, 2), unsentDoc.storageKey)));
      assert.equal((await Attachment.findById(pendingDoc._id).lean()).purgedAt, null, "pending scan untouched");
      assert.ok(!fs.existsSync(path.join(UPLOADS, "cc", orphanKey)));
      assert.ok(fs.existsSync(path.join(UPLOADS, "dd", freshOrphan)), "recent orphan kept (retention)");
      assert.ok(!fs.existsSync(path.join(UPLOADS, "cc", `.tmp-${"e".repeat(48)}`)));
      await Attachment.deleteOne({ _id: pendingDoc._id });
    });

    test("jobs cannot overlap (shared lock)", async () => {
      await require("../../models/jobLockModel").create({ name: "upload-cleanup", holder: "other-process", expiresAt: new Date(Date.now() + 60000) });
      const result = await jobs.runLocked("upload-cleanup", () => cleanup.run({ apply: true }));
      assert.equal(result.ran, false);
      await require("../../models/jobLockModel").deleteMany({});
    });
  });

  describe("homework reminders", () => {
    test("reminds parent and student account once; skips done, self-done and suspended accounts", async () => {
      const settings = await reminders.getSettings();
      assert.equal(settings.enabled, true);
      const first = await reminders.sendDueReminders(settings);
      assert.ok(first.created >= 2);
      const parentKeys = (await Notification.find({ user: ctx.p1._id, type: "homework_due" }).lean()).map((n) => n.key);
      assert.deepEqual(parentKeys, [`homework_due:${ctx.hwDue._id}`]);
      assert.equal(await Notification.countDocuments({ user: ctx.studentUser, type: "homework_due" }), 1);
      assert.equal(await Notification.countDocuments({ user: ctx.p3._id }), 0, "suspended parent");
      const second = await reminders.sendDueReminders(settings);
      assert.equal(second.created, 0, "no duplicates");
    });

    test("daily job runs once per day, retries failures up to 3 times", async () => {
      const day = today();
      await JobRun.deleteMany({ name: "homework-reminders" });
      assert.deepEqual(await scheduler.dailyDue("homework-reminders", day), { due: true, attempt: 1 });
      await JobRun.create({ name: "homework-reminders", day, status: "failed", attempt: 1, startedAt: new Date() });
      assert.deepEqual(await scheduler.dailyDue("homework-reminders", day), { due: true, attempt: 2 });
      await JobRun.create([{ name: "homework-reminders", day, status: "failed", attempt: 2, startedAt: new Date() }, { name: "homework-reminders", day, status: "failed", attempt: 3, startedAt: new Date() }]);
      assert.equal((await scheduler.dailyDue("homework-reminders", day)).due, false, "max attempts");
      await JobRun.deleteMany({ name: "homework-reminders" });
      await JobRun.create({ name: "homework-reminders", day, status: "ok", startedAt: new Date() });
      assert.equal((await scheduler.dailyDue("homework-reminders", day)).due, false);
    });

    test("admin controls settings (validated, audited); others cannot", async () => {
      ok(await api("GET", "/admin/ops/reminders", ctx.A));
      assert.equal((await api("PUT", "/admin/ops/reminders", ctx.A, { hour: 3 })).status, 400);
      const updated = await api("PUT", "/admin/ops/reminders", ctx.A, { hour: 18, today: false });
      ok(updated);
      assert.equal(updated.json.data.hour, 18);
      assert.equal(updated.json.data.today, false);
      assert.ok(await AuditLog.exists({ action: "settings.reminders" }));
      for (const token of [ctx.T1, ctx.P1, ctx.ST]) assert.equal((await api("PUT", "/admin/ops/reminders", token, { hour: 10 })).status, 403);
      const jobsRes = await api("GET", "/admin/ops/jobs", ctx.A);
      ok(jobsRes);
      assert.equal(jobsRes.json.data.scanner.configured, true);
    });
  });

  describe("report export", () => {
    test("parent-safe content for every role; internal notes never exported", async () => {
      const id = ctx.kids[0]._id;
      for (const token of [ctx.A, ctx.T1, ctx.S, ctx.P1, ctx.ST]) {
        const res = await api("GET", `/exports/students/${id}/report?period=month`, token);
        ok(res);
        assert.ok(!JSON.stringify(res.json).includes(INTERNAL), "no internal note");
        assert.equal(res.json.data.student.halaqa, "حلقة الإصدار");
        assert.equal(res.json.data.student.teacher, "معلم الحلقة");
        assert.equal(res.json.data.sessions[0].memorization.mistakes, 2);
      }
      const parentView = await api("GET", `/exports/students/${id}/report`, ctx.P1);
      assert.equal(parentView.json.data.sessions[0].note, "أحسن اليوم");
      assert.equal(parentView.json.data.parentPhone, null, "parent phone only for staff");
      const studentView = await api("GET", `/exports/students/${id}/report`, ctx.ST);
      assert.equal(studentView.json.data.sessions[0].note, null, "student does not see parent note");
      const me = await api("GET", "/exports/students/me/report", ctx.ST);
      ok(me);
      assert.equal(me.json.data.student.fullName, "سالم الأول");
      assert.equal((await api("GET", "/exports/students/me/report", ctx.P1)).status, 400, "me is for student accounts only");
      const staffView = await api("GET", `/exports/students/${id}/report`, ctx.T1);
      assert.equal(staffView.json.data.parentPhone, "01200000061");
      assert.ok(Array.isArray(staffView.json.data.homework));
      assert.ok(!JSON.stringify(staffView.json.data.homework).includes("teacherNote"));
    });

    test("no export outside permissions", async () => {
      const id = ctx.kids[0]._id;
      for (const token of [ctx.T2, ctx.S2, ctx.P2]) assert.equal((await api("GET", `/exports/students/${id}/report`, token)).status, 404);
      assert.equal((await api("GET", `/exports/students/${ctx.kids[1]._id}/report`, ctx.ST)).status, 404);
      assert.equal((await api("GET", `/exports/students/${id}/report`)).status, 401);
    });
  });

  describe("program group rooms", () => {
    test("group room: teacher, program supervisors, admin, enrolled parents only — never students", async () => {
      const typeRes = await api("POST", "/programs/types", ctx.A, { name: "دورة الإصدار" });
      const prog = await api("POST", "/programs", ctx.A, { name: "برنامج الإجازة", type: typeRes.json.data._id, deliveryMode: "online", status: "open", supervisors: [String(ctx.sup._id)] });
      ok(prog, 201);
      ctx.program = prog.json.data._id;
      const group = await api("POST", `/programs/${ctx.program}/groups`, ctx.A, { name: "مجموعة أ", teacher: String(ctx.t2._id) });
      ok(group, 201);
      ctx.group = group.json.data._id;
      ok(await api("POST", `/programs/${ctx.program}/enrollments`, ctx.A, { students: [String(ctx.kids[1]._id)], group: ctx.group }), 201);
      await new Promise((r) => setTimeout(r, 300));
      const list = await api("GET", "/chat/conversations", ctx.P2);
      const room = list.json.data.find((c) => c.title === "برنامج الإجازة — مجموعة أ");
      assert.ok(room, "enrolled parent sees group room");
      assert.equal(room.subtitle, "غرفة مجموعة البرنامج");
      ctx.groupRoom = String(room.id);
      const detail = await api("GET", `/chat/conversations/${ctx.groupRoom}`, ctx.P2);
      const names = detail.json.data.members.map((m) => m.name).sort();
      assert.deepEqual(names, ["مدير الإصدار", "مشرف البرنامج", "معلم آخر", "ولي أمر ثان"].sort());
      ok(await api("POST", `/chat/conversations/${ctx.groupRoom}/messages`, ctx.P2, { text: "السلام عليكم مجموعة البرنامج" }), 201);
      for (const token of [ctx.P1, ctx.T1, ctx.S2]) assert.equal((await api("GET", `/chat/conversations/${ctx.groupRoom}`, token)).status, 404);
      assert.equal((await api("GET", `/chat/conversations/${ctx.groupRoom}`, ctx.ST)).status, 403);
      ok(await api("GET", `/chat/conversations/${ctx.groupRoom}`, ctx.S));
    });

    test("withdraw removes the parent (history kept); suspended also removed", async () => {
      const enrollment = await require("../../models/enrollmentModel").findOne({ student: ctx.kids[1]._id, program: ctx.program }).lean();
      ok(await api("POST", `/programs/${ctx.program}/enrollments/bulk`, ctx.A, { action: "suspend", ids: [String(enrollment._id)] }));
      await new Promise((r) => setTimeout(r, 300));
      assert.equal((await api("GET", `/chat/conversations/${ctx.groupRoom}/messages`, ctx.P2)).status, 404);
      assert.ok(await Message.exists({ conversation: ctx.groupRoom, text: "السلام عليكم مجموعة البرنامج" }), "messages kept");
      ok(await api("POST", `/programs/${ctx.program}/enrollments/bulk`, ctx.A, { action: "reactivate", ids: [String(enrollment._id)] }));
      await new Promise((r) => setTimeout(r, 300));
      ok(await api("GET", `/chat/conversations/${ctx.groupRoom}`, ctx.P2));
      ok(await api("POST", `/programs/${ctx.program}/enrollments/bulk`, ctx.A, { action: "withdraw", ids: [String(enrollment._id)] }));
      await new Promise((r) => setTimeout(r, 300));
      assert.equal((await api("GET", `/chat/conversations/${ctx.groupRoom}`, ctx.P2)).status, 404);
    });

    test("completed program closes the room (read-only)", async () => {
      ok(await api("PATCH", `/programs/${ctx.program}`, ctx.A, { status: "completed" }));
      await new Promise((r) => setTimeout(r, 300));
      const detail = await api("GET", `/chat/conversations/${ctx.groupRoom}`, ctx.T2);
      ok(detail);
      assert.equal(detail.json.data.canSend, false);
      assert.match(detail.json.data.reason, /البرنامج/);
    });
  });

  describe("web push", () => {
    test("disabled without VAPID keys", async () => {
      const res = await api("POST", "/push/subscribe", ctx.P1, { subscription: { endpoint: "https://push.example.com/x", keys: { p256dh: "a", auth: "b" } } });
      assert.equal(res.status, 503);
    });

    test("encrypted generic payload with VAPID; invalid subscriptions removed", async () => {
      const keys = webpush.generateVAPIDKeys();
      Object.assign(process.env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:admin@example.com" });
      // خدمة push وهمية عبر HTTPS بشهادة ذاتية (داخل الاختبار فقط)
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "waed-push-"));
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", `${dir}/k.pem`, "-out", `${dir}/c.pem`, "-days", "1", "-subj", "/CN=localhost"], { stdio: "ignore" });
      const received = [];
      let reply = 201;
      const server = https.createServer({ key: fs.readFileSync(`${dir}/k.pem`), cert: fs.readFileSync(`${dir}/c.pem`) }, (req, res) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => { received.push({ headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(reply); res.end(); });
      });
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      const prevTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
      try {
        const client = require("crypto").createECDH("prime256v1");
        client.generateKeys();
        const subscription = {
          endpoint: `https://127.0.0.1:${server.address().port}/push/abc123456789`,
          keys: { p256dh: client.getPublicKey().toString("base64url"), auth: require("crypto").randomBytes(16).toString("base64url") },
        };
        const config = await api("GET", "/push/config", ctx.T1);
        assert.equal(config.json.data.publicKey, keys.publicKey);
        ok(await api("POST", "/push/subscribe", ctx.T1, { subscription }), 201);
        assert.equal((await api("POST", "/push/subscribe", ctx.T1, { subscription: { endpoint: "http://insecure.example.com/x", keys: subscription.keys } })).status, 400);
        const secondDevice = { ...subscription, endpoint: `${subscription.endpoint}-device-2` };
        ok(await api("POST", "/push/subscribe", ctx.T1, { subscription: secondDevice }), 201);
        assert.equal(await PushSubscription.countDocuments({ user: ctx.t1._id }), 2, "same account supports multiple devices");
        ok(await api("POST", "/push/unsubscribe", ctx.T1, { endpoint: secondDevice.endpoint }));
        ok(await api("POST", "/push/subscribe", ctx.P1, { subscription }), 201);
        assert.equal(String((await PushSubscription.findOne({ endpoint: subscription.endpoint }).lean()).user), String(ctx.p1._id), "device moves to the new account");
        ok(await api("POST", "/push/subscribe", ctx.T1, { subscription }), 201);
        // إشعار واحد لكل فترة غير مقروءة: المعلم يقرأ الغرفة أولًا حتى يُنشأ إشعار جديد
        ok(await api("POST", `/chat/conversations/${ctx.room}/read`, ctx.T1));
        ok(await api("POST", `/chat/conversations/${ctx.room}/messages`, ctx.P1, { text: "رسالة سرية لا تظهر على شاشة القفل" }), 201);
        for (let i = 0; i < 50 && !received.length; i += 1) await new Promise((r) => setTimeout(r, 50));
        assert.equal(received.length, 1);
        const { headers, body } = received[0];
        assert.match(headers.authorization, /^vapid t=.+, k=/);
        assert.equal(headers["content-encoding"], "aes128gcm");
        assert.ok(!body.toString("latin1").includes("رسالة سرية") && !body.includes(Buffer.from("رسالة سرية")), "payload encrypted");
        // فك التشفير بمفتاح العميل: اسم المرسل والغرفة، بدون محتوى الرسالة افتراضيًا
        const ece = require("http_ece");
        const open = (buf) => JSON.parse(ece.decrypt(buf, { version: "aes128gcm", privateKey: client, authSecret: subscription.keys.auth }).toString());
        const shown = open(body);
        assert.equal(shown.title, "واعد — الرسائل");
        assert.equal(shown.body, "ولي أمر أول\nأرسل رسالة جديدة في غرفة حلقة الإصدار.");
        assert.equal(shown.url, `/dashboard/messages/${ctx.room}`);
        assert.equal(shown.tag, `waed-msg-${ctx.room}`);
        assert.match(shown.eventId, /^[a-f\d]{24}$/);
        assert.equal(shown.unread, 1);

        // كل رسالة push مستقل، حتى داخل نفس فترة عدم القراءة.
        for (let i = 0; i < 2; i += 1) ok(await api("POST", `/chat/conversations/${ctx.room}/messages`, ctx.P1, { text: `تتابع ${i}` }), 201);
        for (let i = 0; i < 80 && received.length < 3; i += 1) await new Promise((r) => setTimeout(r, 50));
        assert.equal(received.length, 3, "three sequential messages produce three pushes");
        const firstThree = received.map((item) => open(item.body));
        assert.equal(new Set(firstThree.map((item) => item.eventId)).size, 3, "event ids are unique");
        assert.ok(firstThree[2].unread >= 3);
        assert.ok(firstThree.every((item) => item.tag === `waed-msg-${ctx.room}`));

        const burstKey = "push-burst-0001";
        const burst = Array.from({ length: 10 }, (_, i) => api("POST", `/chat/conversations/${ctx.room}/messages`, ctx.P1, { text: `دفعة ${i}`, ...(i === 0 ? { clientKey: burstKey } : {}) }));
        (await Promise.all(burst)).forEach((result) => ok(result, 201));
        for (let i = 0; i < 120 && received.length < 13; i += 1) await new Promise((r) => setTimeout(r, 50));
        assert.equal(received.length, 13, "ten concurrent messages produce ten pushes");
        assert.equal(new Set(received.map((item) => open(item.body).eventId)).size, 13);
        const duplicate = await api("POST", `/chat/conversations/${ctx.room}/messages`, ctx.P1, { text: "دفعة 0", clientKey: burstKey });
        assert.equal(duplicate.json.duplicate, true);
        await new Promise((r) => setTimeout(r, 150));
        assert.equal(received.length, 13, "retrying the same event id does not push again");

        // محادثة خاصة (الإدارة↔المعلم): ولي الأمر والمعلم لا يتراسلان مباشرة
        const direct = await api("POST", "/chat/direct", ctx.A, { userId: String(ctx.t1._id) });
        ok(direct, 201);
        ok(await api("POST", `/chat/conversations/${direct.json.data.id}/messages`, ctx.A, { text: "محادثة ثانية" }), 201);
        for (let i = 0; i < 80 && received.length < 14; i += 1) await new Promise((r) => setTimeout(r, 50));
        assert.equal(open(received[13].body).tag, `waed-msg-${direct.json.data.id}`, "conversations keep independent tags");
        // المعاينة: لهذا الجهاز فقط، ومن صاحبه فقط
        assert.equal((await api("POST", "/push/preferences", ctx.P1, { endpoint: subscription.endpoint, preview: true })).status, 404, "not the owner");
        ok(await api("POST", "/push/preferences", ctx.T1, { endpoint: subscription.endpoint, preview: true }));
        const cfgDevice = await h.api("GET", `/push/config?endpoint=${encodeURIComponent(subscription.endpoint)}`, { token: ctx.T1 });
        assert.equal(cfgDevice.json.data.device.preview, true);
        ok(await api("POST", `/chat/conversations/${ctx.room}/read`, ctx.T1));
        ok(await api("POST", `/chat/conversations/${ctx.room}/messages`, ctx.P1, { text: "نص المعاينة المسموح" }), 201);
        for (let i = 0; i < 50 && received.length < 15; i += 1) await new Promise((r) => setTimeout(r, 50));
        assert.equal(open(received[14].body).body, "ولي أمر أول · حلقة الإصدار\nنص المعاينة المسموح");
        await new Promise((r) => setTimeout(r, 100));
        assert.ok((await PushSubscription.findOne({ endpoint: subscription.endpoint }).lean()).lastSuccessAt);
        reply = 410;
        await api("POST", `/chat/conversations/${ctx.room}/read`, ctx.T1);
        ok(await api("POST", `/chat/conversations/${ctx.room}/messages`, ctx.P1, { text: "رسالة ثانية" }), 201);
        for (let i = 0; i < 50 && (await PushSubscription.countDocuments({ endpoint: subscription.endpoint })); i += 1) await new Promise((r) => setTimeout(r, 50));
        assert.equal(await PushSubscription.countDocuments({ endpoint: subscription.endpoint }), 0, "410 removes subscription");
        ok(await api("POST", "/push/subscribe", ctx.T1, { subscription }), 201);
        ok(await api("POST", "/push/unsubscribe", ctx.T1, { endpoint: subscription.endpoint }));
        assert.equal(await PushSubscription.countDocuments({ user: ctx.t1._id }), 0);
      } finally {
        if (prevTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prevTls;
        server.close();
        fs.rmSync(dir, { recursive: true, force: true });
        ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"].forEach((k) => delete process.env[k]);
      }
    });

    test("lock-screen text: sender and room, no private content; safe deep links", () => {
      const push = require("../../utils/webPush");
      const msg = (extra, opt) => JSON.parse(push.payloadFor({ type: "message", key: "message:abc:1", link: "/dashboard/messages/abc", title: "t", body: "نص خاص", push: { sender: "أحمد محمد", preview: "نص خاص", tag: "msg-abc", ...extra } }, opt));
      assert.deepEqual(msg({ place: "حلقة الفجر", room: "halaqa" }), { title: "واعد — الرسائل", body: "أحمد محمد\nأرسل رسالة جديدة في غرفة حلقة الفجر.", url: "/dashboard/messages/abc", tag: "waed-msg-abc" });
      assert.deepEqual(msg({ place: "حلقة الفجر", room: "halaqa", eventId: "507f1f77bcf86cd799439011", unread: 3 }), { title: "واعد — الرسائل (3)", body: "أحمد محمد\nأرسل رسالة جديدة في غرفة حلقة الفجر.", url: "/dashboard/messages/abc", tag: "waed-msg-abc", eventId: "507f1f77bcf86cd799439011", unread: 3 });
      assert.equal(msg({ place: null, room: "direct" }).body, "أحمد محمد\nأرسل لك رسالة خاصة.");
      assert.equal(msg({ place: null, room: "direct" }, { preview: true }).body, "أحمد محمد\nنص خاص");
      const hw = JSON.parse(push.payloadFor({ type: "homework_due", key: "homework_due:h1", title: "موعد واجب يوسف غدًا", body: "حفظ", link: "/dashboard/children/k1?tab=homework" }));
      assert.equal(hw.body, "تذكير: موعد تسليم واجب قريب.", "no child name by default");
      assert.equal(hw.url, "/dashboard/children/k1?tab=homework");
      assert.notEqual(hw.tag, JSON.parse(push.payloadFor({ type: "homework_due", key: "homework_due:h2" })).tag, "separate reminders do not replace each other");
      for (const bad of ["javascript:alert(1)", "https://evil.example/dashboard", "//evil.example", "/dashboard/../admin", "/dashboard/x?<script>", "/outside"]) {
        assert.equal(push.safeLink(bad), "/dashboard/notifications", bad);
      }
    });
  });

  test("health advertises the minimum compatible client", async () => {
    const res = await api("GET", "/health");
    assert.equal(res.json.minClient, 6);
  });
});
