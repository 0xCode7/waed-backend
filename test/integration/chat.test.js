// Phase 05: المحادثات الخاصة وغرف الحلقات والمرفقات والتحديث الفوري — بيانات وهمية وقاعدة اختبار معزولة فقط
const fs = require("fs");
const os = require("os");
const path = require("path");
const UPLOADS = fs.mkdtempSync(path.join(os.tmpdir(), "waed-chat-test-"));
process.env.UPLOAD_DIR = UPLOADS;
// فحص الفيروسات له اختباراته الخاصة (finalRelease.test.js بخادم clamd)؛ هنا تجاوز التطوير المسموح خارج الإنتاج فقط
process.env.CLAMAV_MODE = "off";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const User = require("../../models/userModel");
const Conversation = require("../../models/conversationModel");
const Member = require("../../models/conversationMemberModel");
const Message = require("../../models/messageModel");
const Notification = require("../../models/notificationModel");
const AuditLog = require("../../models/auditLogModel");
const h = require("../support/testServer");
const scanner = require("../../utils/attachmentScan");

const api = (method, p, token, body) => h.api(method, p, { token, body });
const ok = (res, status = 200) => assert.equal(res.status, status, JSON.stringify(res.json));
const ctx = {};
const base = () => `http://127.0.0.1:${h.port()}/api`;

// ملفات وهمية صغيرة بتوقيعات حقيقية
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(200, 1)]);
const EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(300, 0)]);
const HTML = Buffer.from("<!doctype html><script>alert(1)</script>".padEnd(200, " "));
const WEBM_AUDIO = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from("webm"), Buffer.alloc(300, 2)]);

async function upload(token, conversationId, buffer, { name = "تسجيل.webm", voice = false, duration } = {}) {
  const response = await fetch(`${base()}/chat/conversations/${conversationId}/attachments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream", "X-Forwarded-For": "10.250.0.1",
      "X-File-Name": encodeURIComponent(name), ...(voice ? { "X-Voice": "1" } : {}), ...(duration ? { "X-Duration": String(duration) } : {}),
    },
    body: buffer,
  });
  const result = { status: response.status, json: await response.json().catch(() => ({})) };
  await scanner.idle();
  return result;
}

async function download(token, id) {
  const response = await fetch(`${base()}/chat/attachments/${id}`, { headers: { Authorization: `Bearer ${token}`, "X-Forwarded-For": "10.250.0.2" } });
  return { status: response.status, type: response.headers.get("content-type"), csp: response.headers.get("content-security-policy"), body: Buffer.from(await response.arrayBuffer()) };
}

const roomOf = async (halaqaId) => Conversation.findOne({ type: "halaqa", halaqa: halaqaId }).lean();
const send = (token, id, text, extra = {}) => api("POST", `/chat/conversations/${id}/messages`, token, { text, ...extra });

before(async () => {
  await h.start();
  const admin = await h.createUser({ name: "مدير المحادثات", phone: "01000000051", role: "admin" });
  const t1 = await h.createUser({ name: "المعلم الأول", phone: "01100000051", role: "teacher" });
  const t2 = await h.createUser({ name: "المعلم الثاني", phone: "01100000052", role: "teacher" });
  const s1 = await h.createUser({ name: "المشرف الأول", phone: "01100000053", role: "supervisor" });
  const s2 = await h.createUser({ name: "المشرف الثاني", phone: "01100000054", role: "supervisor" });
  const p1 = await h.createUser({ name: "ولي الأمر الأول", phone: "01200000051", role: "parent" });
  const p2 = await h.createUser({ name: "ولي الأمر الثاني", phone: "01200000052", role: "parent" });
  const p3 = await h.createUser({ name: "ولي الأمر الثالث", phone: "01200000053", role: "parent" });
  const p4 = await h.createUser({ name: "ولي أمر موقوف", phone: "01200000054", role: "parent", active: false });
  Object.assign(ctx, { admin, t1, t2, s1, s2, p1, p2, p3, p4 });
  for (const [key, phone] of [["A", "01000000051"], ["T1", "01100000051"], ["T2", "01100000052"], ["S1", "01100000053"], ["S2", "01100000054"], ["P1", "01200000051"], ["P2", "01200000052"], ["P3", "01200000053"]]) {
    ctx[key] = (await h.login(phone)).token;
  }
  // الحلقات تُنشأ عبر الـAPI لاختبار إنشاء الغرفة تلقائيًا
  const h1 = await api("POST", "/halaqas", ctx.A, { name: "حلقة الفجر", teacher: String(t1._id), supervisor: String(s1._id), days: [0, 1, 2, 3, 4, 5, 6] });
  const h2 = await api("POST", "/halaqas", ctx.A, { name: "حلقة العصر", teacher: String(t2._id), days: [6] });
  ok(h1, 201); ok(h2, 201);
  ctx.h1 = h1.json.data._id; ctx.h2 = h2.json.data._id;
  const kids = await Student.create([
    { fullName: "يوسف الأول", age: 9, gender: "male", parent: p1._id, halaqa: ctx.h1 },
    { fullName: "سلمى الثاني", age: 8, gender: "female", parent: p2._id, halaqa: ctx.h2 },
    { fullName: "عمر الثالث", age: 10, gender: "male", parent: p3._id, halaqa: ctx.h1 },
    { fullName: "طالب ولي موقوف", age: 10, gender: "male", parent: p4._id, halaqa: ctx.h1 },
  ]);
  ctx.kids = kids;
  // حساب طالب حقيقي (بعد تغيير كلمة المرور المؤقتة)
  const account = await api("POST", `/students/${kids[0]._id}/account`, ctx.A);
  ok(account, 201);
  const { login, password } = account.json.data.credentials;
  const first = await h.login(login, password);
  ok(await api("PATCH", "/auth/change-password", first.token, { currentPassword: password, newPassword: "StudentChat123" }));
  ctx.ST = (await h.login(login, "StudentChat123")).token;
});

after(async () => {
  await h.stop();
  fs.rmSync(UPLOADS, { recursive: true, force: true });
});

describe("phase 05 messaging", { concurrency: false }, () => {
describe("halaqa rooms", () => {
  test("creating a halaqa creates exactly one room; re-saving never duplicates it", async () => {
    const room = await roomOf(ctx.h1);
    assert.ok(room, "room created with halaqa");
    assert.equal(room.title, "حلقة الفجر");
    ok(await api("PATCH", `/halaqas/${ctx.h1}`, ctx.A, { startTime: "16:30" }));
    ok(await api("PATCH", `/halaqas/${ctx.h1}`, ctx.A, { startTime: "16:30" }));
    assert.equal(await Conversation.countDocuments({ type: "halaqa", halaqa: ctx.h1 }), 1);
    ctx.room1 = String(room._id);
    ctx.room2 = String((await roomOf(ctx.h2))._id);
  });

  test("members: teacher, supervisor, active parents of the halaqa, admin — never students or suspended accounts", async () => {
    const res = await api("GET", `/chat/conversations/${ctx.room1}`, ctx.P1);
    ok(res);
    const names = res.json.data.members.map((m) => m.name).sort();
    assert.deepEqual(names, ["المشرف الأول", "المعلم الأول", "مدير المحادثات", "ولي الأمر الأول", "ولي الأمر الثالث"].sort());
    assert.ok(res.json.data.members.every((m) => m.role !== "student"));
    assert.equal(res.json.data.canSend, true, "parents are not read-only");
  });

  test("parent lists only his child's room; other parent and other supervisor get 404", async () => {
    const list = await api("GET", "/chat/conversations", ctx.P1);
    ok(list);
    const ids = list.json.data.map((c) => String(c.id));
    assert.ok(ids.includes(ctx.room1));
    assert.ok(!ids.includes(ctx.room2));
    for (const token of [ctx.P2, ctx.S2]) {
      assert.equal((await api("GET", `/chat/conversations/${ctx.room1}`, token)).status, 404);
      assert.equal((await api("GET", `/chat/conversations/${ctx.room1}/messages`, token)).status, 404);
      assert.equal((await send(token, ctx.room1, "محاولة")).status, 404);
    }
    ok(await api("GET", `/chat/conversations/${ctx.room1}`, ctx.S1));
  });

  test("students are blocked from every chat endpoint and can never be added", async () => {
    for (const p of ["/chat/conversations", "/chat/unread", "/chat/contacts", `/chat/conversations/${ctx.room1}`, "/chat/stream"]) {
      assert.equal((await api("GET", p, ctx.ST)).status, 403, p);
    }
    assert.equal((await send(ctx.ST, ctx.room1, "x")).status, 403);
    const studentUser = await User.findOne({ role: "student" }).lean();
    const add = await api("POST", `/chat/admin/rooms/${ctx.room1}/members`, ctx.A, { userId: String(studentUser._id) });
    assert.equal(add.status, 400);
    assert.match(add.json.message, /طالب/);
  });

  test("teacher and parent cannot manage membership", async () => {
    for (const token of [ctx.T1, ctx.P1, ctx.S1]) {
      assert.equal((await api("POST", `/chat/admin/rooms/${ctx.room1}/members`, token, { userId: String(ctx.p2._id) })).status, 403);
      assert.equal((await api("DELETE", `/chat/admin/rooms/${ctx.room1}/members/${ctx.p3._id}`, token)).status, 403);
      assert.equal((await api("PATCH", `/chat/admin/rooms/${ctx.room1}`, token, { status: "paused" })).status, 403);
    }
  });
});

describe("messages", () => {
  test("send, unread counts, one event per message, read resets", async () => {
    const m1 = await send(ctx.P1, ctx.room1, "السلام عليكم، هل الحلقة غدًا في موعدها؟");
    ok(m1, 201);
    ctx.m1 = m1.json.data.id;
    const unread = await api("GET", "/chat/unread", ctx.T1);
    assert.equal(unread.json.data.unread, 1);
    ok(await send(ctx.P1, ctx.room1, "رسالة ثانية"), 201);
    assert.equal(await Notification.countDocuments({ user: ctx.t1._id, type: "message" }), 2, "each message is an independent event");
    assert.equal(await Notification.countDocuments({ user: ctx.p1._id, type: "message" }), 0, "sender not notified");
    assert.equal(await Notification.countDocuments({ user: ctx.p4._id }), 0, "suspended account never notified");
    ok(await api("POST", `/chat/conversations/${ctx.room1}/read`, ctx.T1));
    assert.equal((await api("GET", "/chat/unread", ctx.T1)).json.data.unread, 0);
    assert.equal(await Notification.countDocuments({ user: ctx.t1._id, type: "message", readAt: null }), 0);
    ok(await send(ctx.P3, ctx.room1, "وعليكم السلام"), 201);
    assert.equal(await Notification.countDocuments({ user: ctx.t1._id, type: "message" }), 3, "new event after reading");
  });

  test("reactions: one per member, members only, sender notified once, removable", async () => {
    const react = (token, emoji, id = ctx.m1) => api("PUT", `/chat/messages/${id}/reaction`, token, { emoji });
    ok(await react(ctx.T1, "👍"));
    const second = await react(ctx.T1, "🤲");
    ok(second);
    assert.deepEqual(second.json.data.reactions, [{ emoji: "🤲", count: 1, users: [String(ctx.t1._id)] }]);
    await Promise.all([react(ctx.P3, "🤲"), react(ctx.P3, "🤲"), react(ctx.P1, "❤️")]);
    const list = await api("GET", `/chat/conversations/${ctx.room1}/messages`, ctx.P1);
    const view = list.json.data.find((m) => m.id === ctx.m1).reactions;
    assert.deepEqual(view.map((r) => [r.emoji, r.count]), [["❤️", 1], ["🤲", 2]]);
    const notes = await Notification.find({ user: ctx.p1._id, key: /:reaction:/ }).lean();
    assert.equal(notes.length, 2, "one per reactor, none for own reaction");
    assert.match(notes[0].title, /تفاعل مع رسالتك/);
    assert.equal((await react(ctx.P2, "👍")).status, 404, "outsider");
    assert.equal((await react(ctx.ST, "👍")).status, 403, "student");
    assert.equal((await react(ctx.T1, "💩")).status, 400);
    assert.equal((await react(ctx.T1, { $ne: 1 })).status, 400);
    assert.deepEqual((await react(ctx.P1, null)).json.data.reactions.map((r) => r.emoji), ["🤲"]);
  });

  test("app inbox: device token reads new unread notifications only, honours mute, preview and revocation", async () => {
    const inbox = async (token, since = 0) => {
      const r = await fetch(`${base()}/push/device/inbox?since=${since}`, { headers: { "X-Device-Token": token, "X-Forwarded-For": "10.250.0.9" } });
      return { status: r.status, json: await r.json() };
    };
    const { token } = (await api("POST", "/push/device", ctx.T2)).json.data;
    const shown = (await api("POST", "/push/device", ctx.T2, { preview: true })).json.data.token;
    const start = (await inbox(token)).json.now;
    ok(await send(ctx.P2, ctx.room2, "نص خاص"), 201);
    ok(await send(ctx.P2, ctx.room2, "نص أحدث"), 201);
    const got = await inbox(token, start);
    assert.equal(got.json.data.length, 1, "latest per conversation");
    assert.equal(got.json.data[0].link, `/dashboard/messages/${ctx.room2}`);
    assert.ok(!JSON.stringify(got.json).includes("نص"), "no message text by default");
    assert.match((await inbox(shown, start)).json.data[0].body, /نص أحدث/);
    assert.equal((await inbox(token, got.json.now)).json.data.length, 0, "not repeated");
    ok(await api("PATCH", `/chat/conversations/${ctx.room2}/mute`, ctx.T2, { duration: "hour" }));
    assert.equal((await inbox(token, start)).json.data.length, 0, "muted");
    ok(await api("PATCH", `/chat/conversations/${ctx.room2}/mute`, ctx.T2, { duration: "off" }));
    ok(await api("POST", `/chat/conversations/${ctx.room2}/read`, ctx.T2));
    assert.equal((await inbox(token, start)).json.data.length, 0, "read");
    // الرمز لا يفتح أي مسار آخر، ويبطل مع كلمة المرور أو الإزالة
    assert.equal((await api("GET", "/chat/conversations", token)).status, 401);
    assert.equal((await inbox("x".repeat(43))).status, 401);
    const gone = await fetch(`${base()}/push/device`, { method: "DELETE", headers: { "X-Device-Token": shown, "X-Forwarded-For": "10.250.0.9" } });
    assert.equal(gone.status, 200);
    assert.equal((await inbox(shown)).status, 401);
    await User.updateOne({ _id: ctx.t2._id }, { $inc: { tokenVersion: 1 } });
    assert.equal((await inbox(token)).status, 401);
    await User.updateOne({ _id: ctx.t2._id }, { $inc: { tokenVersion: -1 } });
  });

  test("receipts: sent, delivered by app or device, read; who saw it is for the sender only", async () => {
    const message = (await send(ctx.P1, ctx.room1, "رسالة لمتابعة القراءة")).json.data;
    const details = async () => (await api("GET", `/chat/messages/${message.id}/receipts`, ctx.P1)).json.data;
    const ids = (list) => list.map((x) => String(x.id));
    const first = await details();
    const total = first.pending.length;
    assert.ok(total >= 3 && !first.read.length && !first.delivered.length, JSON.stringify(first));
    assert.ok(!ids(first.pending).includes(String(ctx.p4._id)), "suspended account not counted");
    assert.ok(!ids(first.pending).includes(String(ctx.p1._id)), "sender not counted");

    ok(await api("POST", "/chat/delivered", ctx.T1));
    assert.deepEqual(ids((await details()).delivered), [String(ctx.t1._id)]);

    const { token } = (await api("POST", "/push/device", ctx.P3)).json.data;
    const inbox = await fetch(`${base()}/push/device/inbox?since=0`, { headers: { "X-Device-Token": token, "X-Forwarded-For": "10.250.0.9" } });
    assert.equal(inbox.status, 200);
    assert.equal((await details()).delivered.length, 2, "a phone notification counts as delivered");

    ok(await api("POST", `/chat/conversations/${ctx.room1}/read`, ctx.T1));
    const after = await details();
    assert.deepEqual(ids(after.read), [String(ctx.t1._id)]);
    assert.equal(after.read.length + after.delivered.length + after.pending.length, total);
    const summary = async () => (await api("GET", `/chat/conversations/${ctx.room1}/receipts`, ctx.P1)).json.data;
    assert.ok(!(new Date((await summary()).readAt || 0) >= new Date(message.createdAt)), "not read by everyone yet");
    await Member.updateMany({ conversation: ctx.room1, active: true }, { lastReadAt: new Date() });
    assert.ok(new Date((await summary()).readAt) >= new Date(message.createdAt), "read by everyone");
    assert.ok((await api("GET", `/chat/conversations/${ctx.room1}`, ctx.P1)).json.data.receipts.readAt);

    assert.equal((await api("GET", `/chat/messages/${message.id}/receipts`, ctx.T1)).status, 403, "other member");
    assert.equal((await api("GET", `/chat/messages/${message.id}/receipts`, ctx.P2)).status, 404, "outsider");
    assert.equal((await api("GET", `/chat/conversations/${ctx.room1}/receipts`, ctx.P2)).status, 404);
    assert.equal((await api("POST", "/chat/delivered", ctx.ST)).status, 403, "student");
  });

  test("the iPhone app origin may call the API; other app origins may not", async () => {
    const allowed = async (origin) => (await fetch(`${base()}/chat/stream`, { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization" } })).headers.get("access-control-allow-origin");
    assert.equal(await allowed("capacitor://waed.site"), "capacitor://waed.site");
    assert.equal(await allowed("capacitor://localhost"), null);
  });

  test("sender cannot be spoofed and clientKey prevents duplicates", async () => {
    const res = await send(ctx.P1, ctx.room1, "رسالة بمفتاح", { sender: String(ctx.t1._id), senderName: "المعلم الأول", clientKey: "key-0001-abcd" });
    ok(res, 201);
    assert.equal(String(res.json.data.sender.id), String(ctx.p1._id));
    assert.equal(res.json.data.sender.name, "ولي الأمر الأول");
    const again = await send(ctx.P1, ctx.room1, "رسالة بمفتاح", { clientKey: "key-0001-abcd" });
    ok(again);
    assert.equal(again.json.duplicate, true);
    assert.equal(String(again.json.data.id), String(res.json.data.id));
    assert.equal(await Message.countDocuments({ clientKey: "key-0001-abcd" }), 1);
  });

  test("reply, search (regex-safe) and pagination", async () => {
    const reply = await send(ctx.T1, ctx.room1, "نعم في موعدها بإذن الله", { replyTo: ctx.m1 });
    ok(reply, 201);
    assert.equal(String(reply.json.data.replyTo.id), String(ctx.m1));
    assert.equal(reply.json.data.replyTo.senderName, "ولي الأمر الأول");
    const otherRoomMsg = await send(ctx.T2, ctx.room2, "رسالة في حلقة أخرى");
    ok(otherRoomMsg, 201);
    assert.equal((await send(ctx.T1, ctx.room1, "رد خاطئ", { replyTo: otherRoomMsg.json.data.id })).status, 400, "reply must be in same room");
    const found = await api("GET", `/chat/conversations/${ctx.room1}/search?q=${encodeURIComponent("موعدها")}`, ctx.P3);
    ok(found);
    assert.ok(found.json.data.length >= 2);
    ok(await api("GET", `/chat/conversations/${ctx.room1}/search?q=${encodeURIComponent("(.*")}`, ctx.P3));
    for (let i = 0; i < 33; i += 1) await Message.create({ conversation: ctx.room1, sender: ctx.t1._id, senderName: "المعلم الأول", senderRole: "teacher", text: `رسالة ${i}` });
    const page1 = await api("GET", `/chat/conversations/${ctx.room1}/messages`, ctx.P1);
    ok(page1);
    assert.equal(page1.json.data.length, 30);
    assert.equal(page1.json.hasMore, true);
    const page2 = await api("GET", `/chat/conversations/${ctx.room1}/messages?before=${page1.json.data[0].id}`, ctx.P1);
    ok(page2);
    const ids = new Set(page1.json.data.map((m) => String(m.id)));
    assert.ok(page2.json.data.every((m) => !ids.has(String(m.id))), "no overlap between pages");
  });

  test("delete policy: own within 15 minutes, never others'; admin moderates group rooms with audit", async () => {
    const own = await send(ctx.P3, ctx.room1, "رسالة سأحذفها");
    ok(await api("DELETE", `/chat/messages/${own.json.data.id}`, ctx.P3));
    const seen = await api("GET", `/chat/conversations/${ctx.room1}/messages`, ctx.T1);
    const deleted = seen.json.data.find((m) => String(m.id) === String(own.json.data.id));
    assert.equal(deleted.deleted, true);
    assert.equal(deleted.text, null);
    assert.equal((await api("DELETE", `/chat/messages/${ctx.m1}`, ctx.P3)).status, 403, "cannot delete others' message");
    const old = await send(ctx.P3, ctx.room1, "رسالة قديمة");
    await Message.collection.updateOne({ _id: new (require("mongoose").Types.ObjectId)(String(old.json.data.id)) }, { $set: { createdAt: new Date(Date.now() - 20 * 60 * 1000) } });
    assert.equal((await api("DELETE", `/chat/messages/${old.json.data.id}`, ctx.P3)).status, 403, "15-minute window");
    ok(await api("DELETE", `/chat/messages/${old.json.data.id}`, ctx.A));
    assert.ok(await AuditLog.exists({ action: "chat.message_delete" }));
  });
});

describe("notification preferences, mute and badge", () => {
  test("preferences are isolated and validated", async () => {
    const defaults = await api("GET", "/notifications/preferences", ctx.T1);
    assert.equal(defaults.json.data.directMessages, true);
    const updated = await api("PATCH", "/notifications/preferences", ctx.T1, {
      directMessages: false, halaqaMessages: true,
      quietHours: { enabled: true, start: "22:00", end: "07:00" },
    });
    assert.equal(updated.json.data.directMessages, false);
    assert.equal((await api("GET", "/notifications/preferences", ctx.P1)).json.data.directMessages, true, "other user stays unchanged");
    assert.equal((await api("PATCH", "/notifications/preferences", ctx.T1, { homework: "no" })).status, 400);
  });

  test("mute is per conversation and user, expires, while unread and badge continue", async () => {
    const muted = await api("PATCH", `/chat/conversations/${ctx.room1}/mute`, ctx.T1, { duration: "hour" });
    assert.equal(muted.json.data.muted, true);
    const teacherMember = await Member.findOne({ conversation: ctx.room1, user: ctx.t1._id }).lean();
    const parentMember = await Member.findOne({ conversation: ctx.room1, user: ctx.p1._id }).lean();
    assert.ok(teacherMember.mutedUntil > new Date());
    assert.equal(parentMember.mutedUntil, null, "mute is isolated per user");
    ok(await send(ctx.P1, ctx.room1, "رسالة داخل محادثة مكتومة"), 201);
    assert.ok((await api("GET", "/chat/unread", ctx.T1)).json.data.unread > 0, "mute does not change unread");
    assert.ok((await api("GET", "/notifications/badge-count", ctx.T1)).json.data.unread > 0, "badge source remains updated");
    await Member.updateOne({ _id: teacherMember._id }, { mutedUntil: new Date(Date.now() - 1000) });
    const list = await api("GET", "/chat/conversations", ctx.T1);
    assert.equal(list.json.data.find((item) => item.id === String(ctx.room1)).muted, false, "expired mute clears logically");
    assert.equal((await api("PATCH", `/chat/conversations/${ctx.room1}/mute`, ctx.T1, { duration: "off" })).json.data.muted, false);
  });
});

describe("direct messages", () => {
  test("parent and teacher cannot message each other; parent reaches the halaqa supervisor privately", async () => {
    const contacts = await api("GET", "/chat/contacts", ctx.P1);
    ok(contacts);
    assert.deepEqual(contacts.json.data.map((c) => c.name), ["المشرف الأول"]);
    assert.equal((await api("POST", "/chat/direct", ctx.P1, { userId: String(ctx.t1._id) })).status, 403, "parent→teacher");
    assert.equal((await api("POST", "/chat/direct", ctx.T1, { userId: String(ctx.p1._id) })).status, 403, "teacher→parent");
    assert.equal((await api("POST", "/chat/direct", ctx.P1, { userId: String(ctx.s2._id) })).status, 403);
    assert.equal((await api("POST", "/chat/direct", ctx.P1, { userId: String(ctx.p3._id) })).status, 403, "parent↔parent not allowed");
    const teacherContacts = await api("GET", "/chat/contacts", ctx.T1);
    assert.ok(!teacherContacts.json.data.some((c) => c.role === "parent"));
    const dm = await api("POST", "/chat/direct", ctx.P1, { userId: String(ctx.s1._id) });
    ok(dm, 201);
    const again = await api("POST", "/chat/direct", ctx.S1, { userId: String(ctx.p1._id) });
    assert.equal(String(again.json.data.id), String(dm.json.data.id), "same conversation from both sides");
    ctx.dm = String(dm.json.data.id);
    ok(await send(ctx.P1, ctx.dm, "يوسف سيغيب غدًا"), 201);
    for (const token of [ctx.P3, ctx.A, ctx.T1, ctx.T2]) {
      assert.equal((await api("GET", `/chat/conversations/${ctx.dm}/messages`, token)).status, 404, "no one else reads a DM (including admin)");
    }
    const s1list = await api("GET", "/chat/conversations", ctx.S1);
    assert.ok(s1list.json.data.some((c) => String(c.id) === ctx.dm && c.title === "ولي الأمر الأول"));
  });

  test("allowed pairs: admin↔teacher/supervisor, supervisor↔his teachers only", async () => {
    ok(await api("POST", "/chat/direct", ctx.A, { userId: String(ctx.t2._id) }), 201);
    ok(await api("POST", "/chat/direct", ctx.A, { userId: String(ctx.s2._id) }), 201);
    ok(await api("POST", "/chat/direct", ctx.S1, { userId: String(ctx.t1._id) }), 201);
    assert.equal((await api("POST", "/chat/direct", ctx.S1, { userId: String(ctx.t2._id) })).status, 403);
    assert.equal((await api("POST", "/chat/direct", ctx.A, { userId: String(ctx.p1._id) })).status, 403, "admin↔parent goes through requests");
    assert.equal((await api("POST", "/chat/direct", ctx.T1, { userId: String(ctx.t2._id) })).status, 403);
  });

  test("staff rooms: teachers see admin-teachers room, supervisors see admin-supervisors room, parents neither", async () => {
    const tList = (await api("GET", "/chat/conversations", ctx.T1)).json.data;
    const sList = (await api("GET", "/chat/conversations", ctx.S1)).json.data;
    const pList = (await api("GET", "/chat/conversations", ctx.P1)).json.data;
    const teachersRoom = await Conversation.findOne({ type: "admin_teachers", autoMembers: true }).lean();
    const supervisorsRoom = await Conversation.findOne({ type: "admin_supervisors", autoMembers: true }).lean();
    assert.ok(teachersRoom && supervisorsRoom);
    assert.equal(await Conversation.countDocuments({ type: "admin_teachers", autoMembers: true }), 1);
    assert.ok(tList.some((c) => String(c.id) === String(teachersRoom._id)));
    assert.ok(!tList.some((c) => String(c.id) === String(supervisorsRoom._id)));
    assert.ok(sList.some((c) => String(c.id) === String(supervisorsRoom._id)));
    assert.ok(!pList.some((c) => ["admin_teachers", "admin_supervisors"].includes(c.type)));
    assert.equal((await api("GET", `/chat/conversations/${supervisorsRoom._id}`, ctx.T1)).status, 404);
    ok(await send(ctx.A, teachersRoom._id, "اجتماع المعلمين بعد العصر"), 201);
    ctx.teachersRoom = String(teachersRoom._id);
  });
});

describe("membership changes", () => {
  test("moving a student moves the parent's room access; history is kept", async () => {
    ok(await api("PATCH", `/students/${ctx.kids[0]._id}`, ctx.A, { halaqa: ctx.h2 }));
    assert.equal((await api("GET", `/chat/conversations/${ctx.room1}/messages`, ctx.P1)).status, 404, "old room (old and new messages) no longer accessible");
    ok(await api("GET", `/chat/conversations/${ctx.room2}/messages`, ctx.P1));
    const history = await Member.findOne({ conversation: ctx.room1, user: ctx.p1._id, active: false }).lean();
    assert.equal(history.leftReason, "out_of_scope");
    assert.ok(await Message.exists({ conversation: ctx.room1, sender: ctx.p1._id }), "messages are never deleted");
    // DM with the old teacher: readable history, sending blocked
    ok(await api("GET", `/chat/conversations/${ctx.dm}/messages`, ctx.P1));
    const dm = await api("GET", `/chat/conversations/${ctx.dm}`, ctx.P1);
    assert.equal(dm.json.data.canSend, false);
    assert.equal((await send(ctx.P1, ctx.dm, "هل ما زلت هنا؟")).status, 403);
    ok(await api("PATCH", `/students/${ctx.kids[0]._id}`, ctx.A, { halaqa: ctx.h1 }));
    ok(await api("GET", `/chat/conversations/${ctx.room1}`, ctx.P1));
  });

  test("admin removes and re-adds a member; auto-sync respects removal; audit recorded", async () => {
    ok(await api("DELETE", `/chat/admin/rooms/${ctx.room1}/members/${ctx.p3._id}`, ctx.A));
    assert.equal((await api("GET", `/chat/conversations/${ctx.room1}`, ctx.P3)).status, 404);
    await api("GET", "/chat/conversations", ctx.P3); // يشغّل المزامنة
    assert.equal((await api("GET", `/chat/conversations/${ctx.room1}`, ctx.P3)).status, 404, "sync does not re-add excluded member");
    const room = await api("GET", `/chat/admin/rooms/${ctx.room1}`, ctx.A);
    assert.ok(room.json.data.history.some((m) => m.user?.name === "ولي الأمر الثالث" && m.leftReason === "removed_by_admin"));
    ok(await api("POST", `/chat/admin/rooms/${ctx.room1}/members`, ctx.A, { userId: String(ctx.p3._id) }), 201);
    ok(await api("GET", `/chat/conversations/${ctx.room1}`, ctx.P3));
    assert.equal((await api("POST", `/chat/admin/rooms/${ctx.room1}/members`, ctx.A, { userId: String(ctx.p3._id) })).status, 409);
    assert.ok(await AuditLog.exists({ action: "chat.member_remove" }));
    assert.ok(await AuditLog.exists({ action: "chat.member_add" }));
  });

  test("admin search by room or member name; pause/resume; closing the halaqa closes the room", async () => {
    const byMember = await api("GET", `/chat/admin/rooms?q=${encodeURIComponent("الثالث")}`, ctx.A);
    assert.ok(byMember.json.data.some((r) => String(r.id) === ctx.room1));
    ok(await api("PATCH", `/chat/admin/rooms/${ctx.room1}`, ctx.A, { status: "paused" }));
    const paused = await send(ctx.T1, ctx.room1, "اختبار");
    assert.equal(paused.status, 403);
    assert.match(paused.json.message, /موقوفة/);
    ok(await api("GET", `/chat/conversations/${ctx.room1}/messages`, ctx.T1), 200);
    ok(await api("PATCH", `/chat/admin/rooms/${ctx.room1}`, ctx.A, { status: "active" }));
    ok(await send(ctx.T1, ctx.room1, "عادت الغرفة"), 201);
    ok(await api("PATCH", `/halaqas/${ctx.h2}`, ctx.A, { active: false }));
    const closed = await api("GET", `/chat/conversations/${ctx.room2}`, ctx.P2);
    ok(closed);
    assert.equal(closed.json.data.status, "closed");
    assert.equal(closed.json.data.canSend, false);
    assert.equal((await api("PATCH", `/chat/admin/rooms/${ctx.room2}`, ctx.A, { status: "active" })).status, 400);
    ok(await api("PATCH", `/halaqas/${ctx.h2}`, ctx.A, { active: true }));
    assert.equal((await api("GET", `/chat/conversations/${ctx.room2}`, ctx.P2)).json.data.status, "active");
    assert.ok(await AuditLog.exists({ action: "chat.room_status" }));
  });

  test("admin creates a custom staff room with selected teachers only", async () => {
    const res = await api("POST", "/chat/admin/rooms", ctx.A, { type: "admin_teachers", title: "لجنة الاختبارات", members: [String(ctx.t1._id), String(ctx.p1._id)] });
    ok(res, 201);
    const room = await api("GET", `/chat/admin/rooms/${res.json.data.id}`, ctx.A);
    assert.deepEqual(room.json.data.members.map((m) => m.user.role).sort(), ["admin", "teacher"], "parent filtered out");
    ok(await api("GET", `/chat/conversations/${res.json.data.id}`, ctx.T1));
    assert.equal((await api("GET", `/chat/conversations/${res.json.data.id}`, ctx.T2)).status, 404);
  });

  test("admin creates and manages a manual custom group with mixed roles", async () => {
    const byName = await api("GET", `/chat/admin/candidates?q=${encodeURIComponent("الثاني")}`, ctx.A);
    ok(byName);
    assert.ok(byName.json.data.some((u) => String(u.id) === String(ctx.t2._id)));
    const byPhone = await api("GET", "/chat/admin/candidates?q=0120000005", ctx.A);
    ok(byPhone);
    assert.ok(byPhone.json.data.some((u) => u.phone === "01200000051"));
    assert.equal((await api("GET", "/chat/admin/candidates?q=012", ctx.T1)).status, 403, "phone search is admin-only");

    const created = await api("POST", "/chat/admin/rooms", ctx.A, {
      type: "custom", title: "فريق متابعة رمضان",
      members: [String(ctx.t2._id), String(ctx.s2._id), String(ctx.p1._id)],
    });
    ok(created, 201);
    ctx.customRoom = String(created.json.data.id);
    const details = await api("GET", `/chat/admin/rooms/${ctx.customRoom}`, ctx.A);
    assert.deepEqual(details.json.data.members.map((m) => m.user.role).sort(), ["admin", "parent", "supervisor", "teacher"]);
    assert.ok(details.json.data.members.every((m) => m.user.phone));
    for (const token of [ctx.T2, ctx.S2, ctx.P1]) ok(await api("GET", `/chat/conversations/${ctx.customRoom}`, token));
    assert.equal((await api("GET", `/chat/conversations/${ctx.customRoom}`, ctx.T1)).status, 404);

    const added = await api("POST", `/chat/admin/rooms/${ctx.customRoom}/members/batch`, ctx.A, { userIds: [String(ctx.t1._id), String(ctx.p2._id)] });
    ok(added, 201);
    assert.equal(added.json.data.added, 2);
    ok(await send(ctx.P1, ctx.customRoom, "رسالة المجموعة المخصصة"), 201);
    assert.ok((await api("GET", "/chat/unread", ctx.T1)).json.data.unread > 0);
    ok(await api("PATCH", `/chat/admin/rooms/${ctx.customRoom}`, ctx.A, { title: "فريق المتابعة العام" }));
    ok(await api("DELETE", `/chat/admin/rooms/${ctx.customRoom}/members/${ctx.p2._id}`, ctx.A));
    assert.equal((await api("GET", `/chat/conversations/${ctx.customRoom}`, ctx.P2)).status, 404);
    const history = await api("GET", `/chat/admin/rooms/${ctx.customRoom}`, ctx.A);
    assert.ok(history.json.data.history.some((m) => String(m.user?.id) === String(ctx.p2._id) && m.addedBy && m.removedBy));

    ok(await api("PATCH", `/students/${ctx.kids[0]._id}`, ctx.A, { halaqa: ctx.h2 }));
    ok(await api("GET", `/chat/conversations/${ctx.customRoom}`, ctx.P1), 200);
    ok(await api("PATCH", `/students/${ctx.kids[0]._id}`, ctx.A, { halaqa: ctx.h1 }));
    ok(await api("PATCH", `/chat/admin/rooms/${ctx.customRoom}`, ctx.A, { status: "archived" }));
    assert.equal((await send(ctx.T1, ctx.customRoom, "لن ترسل")).status, 403);
    ok(await api("GET", `/chat/conversations/${ctx.customRoom}/messages`, ctx.T1));
  });

  test("suspended account loses access immediately", async () => {
    ok(await api("PATCH", `/users/${ctx.p3._id}`, ctx.A, { active: false }));
    assert.equal((await api("GET", "/chat/conversations", ctx.P3)).status, 401);
    ok(await send(ctx.T1, ctx.room1, "رسالة بعد الإيقاف"), 201);
    const before = await Notification.countDocuments({ user: ctx.p3._id, readAt: null, type: "message" });
    ok(await send(ctx.T1, ctx.room1, "رسالة ثانية بعد الإيقاف"), 201);
    assert.equal(await Notification.countDocuments({ user: ctx.p3._id, readAt: null, type: "message" }), before);
    ok(await api("PATCH", `/users/${ctx.p3._id}`, ctx.A, { active: true }));
    ctx.P3 = (await h.login("01200000053")).token;
  });
});

describe("attachments", () => {
  test("real MIME check: png/pdf accepted, executable or html disguised as image rejected", async () => {
    const img = await upload(ctx.P1, ctx.room1, PNG, { name: "صورة.png" });
    ok(img, 201);
    assert.equal(img.json.data.kind, "image");
    assert.equal(img.json.data.mime, "image/png");
    ctx.img = img.json.data.id;
    ok(await upload(ctx.P1, ctx.room1, PDF, { name: "خطة.pdf" }), 201);
    assert.equal((await upload(ctx.P1, ctx.room1, EXE, { name: "photo.png" })).status, 415);
    assert.equal((await upload(ctx.P1, ctx.room1, HTML, { name: "page.pdf" })).status, 415);
    assert.equal((await upload(ctx.P1, ctx.room1, PNG, { name: "virus.exe" })).status, 415, "blocked extension");
    const big = Buffer.concat([PNG, Buffer.alloc(9 * 1024 * 1024, 1)]);
    assert.equal((await upload(ctx.P1, ctx.room1, big, { name: "big.png" })).status, 413);
  });

  test("voice messages need a duration and respect the limit", async () => {
    const voice = await upload(ctx.P1, ctx.room1, WEBM_AUDIO, { voice: true, duration: 12.4 });
    ok(voice, 201);
    assert.equal(voice.json.data.kind, "voice");
    assert.match(voice.json.data.mime, /^audio\//);
    assert.equal((await upload(ctx.P1, ctx.room1, WEBM_AUDIO, { voice: true })).status, 400);
    assert.equal((await upload(ctx.P1, ctx.room1, WEBM_AUDIO, { voice: true, duration: 400 })).status, 413);
  });

  test("download is authorized per conversation; unsent attachment only for uploader; URL guessing fails", async () => {
    const pending = await download(ctx.P3, ctx.img);
    assert.equal(pending.status, 404, "not yet sent → only the uploader");
    const mine = await download(ctx.P1, ctx.img);
    assert.equal(mine.status, 200);
    ok(await send(ctx.P1, ctx.room1, "", { attachmentId: ctx.img }), 201);
    assert.equal((await send(ctx.P1, ctx.room1, "", { attachmentId: ctx.img })).status, 400, "attachment cannot be reused");
    const member = await download(ctx.P3, ctx.img);
    assert.equal(member.status, 200);
    assert.equal(member.type, "image/png");
    assert.ok(member.csp.includes("sandbox"));
    assert.ok(member.body.equals(PNG), "exact bytes");
    assert.equal((await download(ctx.P2, ctx.img)).status, 404, "other halaqa parent");
    assert.equal((await download(ctx.ST, ctx.img)).status, 403, "student");
    assert.equal((await download(ctx.P1, "6650f0000000000000000000")).status, 404);
    // attachment belongs to its conversation: using it in another conversation fails
    const other = await upload(ctx.S1, ctx.room1, PDF, { name: "x.pdf" });
    const cross = await send(ctx.S1, ctx.dm, "", { attachmentId: other.json.data.id });
    assert.equal(cross.status, 400, "an attachment cannot be reused in another conversation");
  });

  test("deleted message hides its attachment; files are stored outside the code folder", async () => {
    const att = await upload(ctx.P1, ctx.room1, PDF, { name: "حذف.pdf" });
    const msg = await send(ctx.P1, ctx.room1, "ملف", { attachmentId: att.json.data.id });
    ok(await api("DELETE", `/chat/messages/${msg.json.data.id}`, ctx.P1));
    assert.equal((await download(ctx.P3, att.json.data.id)).status, 404);
    const files = fs.readdirSync(UPLOADS, { recursive: true }).filter((f) => /^[a-f0-9]{48}$/.test(path.basename(String(f))));
    assert.ok(files.length >= 3);
    assert.ok(!UPLOADS.startsWith(path.resolve(__dirname, "../..")));
  });
});

describe("real-time stream", () => {
  test("members receive new messages instantly; non-members do not", async () => {
    const open = (token) => {
      const controller = new AbortController();
      const received = [];
      const ready = fetch(`${base()}/chat/stream`, { headers: { Authorization: `Bearer ${token}`, "X-Forwarded-For": "10.250.0.9" }, signal: controller.signal })
        .then(async (response) => {
          assert.equal(response.headers.get("content-type").split(";")[0], "text/event-stream");
          assert.equal(response.headers.get("x-accel-buffering"), "no");
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          (async () => {
            try {
              for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                received.push(decoder.decode(value));
              }
            } catch { /* aborted */ }
          })();
        });
      return { ready, received, close: () => controller.abort() };
    };
    const teacher = open(ctx.T1);
    const outsider = open(ctx.P2);
    try {
      await Promise.all([teacher.ready, outsider.ready]);
      await new Promise((r) => setTimeout(r, 100));
      ok(await send(ctx.P1, ctx.room1, "رسالة فورية للمعلم"), 201);
      await new Promise((r) => setTimeout(r, 300));
      const mine = open(ctx.P1);
      await mine.ready;
      ok(await api("POST", "/chat/delivered", ctx.T1));
      await new Promise((r) => setTimeout(r, 300));
      mine.close();
      assert.match(mine.received.join(""), /event: delivered/, "sender sees the second tick live");
    } finally {
      teacher.close(); outsider.close();
    }
    const tText = teacher.received.join("");
    assert.match(tText, /event: message/);
    assert.match(tText, /رسالة فورية للمعلم/);
    assert.doesNotMatch(outsider.received.join(""), /رسالة فورية للمعلم/);
  });
});
});
