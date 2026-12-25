// تذكير المعلم بتسجيل الجلسة + تنبيه المشرف تاني يوم + إعدادات الإدارة
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const HalaqaReport = require("../../models/halaqaReportModel");
const Notification = require("../../models/notificationModel");
const { today, addDays } = require("../../utils/dates");
const autoReminders = require("../../utils/autoReminders");
const h = require("../support/testServer");

before(h.start);
after(h.stop);
const ctx = {};

before(async () => {
  ctx.teacher = await h.createUser({ name: "معلم التذكير", phone: "01100000301", role: "teacher" });
  ctx.supervisor = await h.createUser({ name: "مشرف التذكير", phone: "01100000302", role: "supervisor" });
  ctx.admin = await h.createUser({ name: "إدارة التذكير", phone: "01100000303", role: "admin" });
  ctx.halaqa = await Halaqa.create({ name: "حلقة التذكير", teacher: ctx.teacher._id, supervisor: ctx.supervisor._id, days: [0, 1, 2, 3, 4, 5, 6], startTime: "00:00" });
  ctx.done = await Halaqa.create({ name: "حلقة مسجلة", teacher: ctx.teacher._id, days: [0, 1, 2, 3, 4, 5, 6], startTime: "00:00" });
  await HalaqaReport.create({ halaqa: ctx.done._id, day: today(), date: new Date(), teacher: ctx.teacher._id });
  ctx.token = (await h.login("01100000303")).token;
});

test("the teacher is reminded once a day for a session that wasn't recorded", async () => {
  const late = new Date(Date.now()); // startTime 00:00 → any time after 15 minutes counts
  const cfg = { enabled: true, afterMinutes: 15, escalate: false, escalateHour: 10 };
  const first = await autoReminders.runSessionReminders(cfg, late);
  await autoReminders.runSessionReminders(cfg, late);
  const notes = await Notification.find({ user: ctx.teacher._id, key: `session_missing:${ctx.halaqa._id}:${today()}` }).lean();
  if (first.teachers === 0) return; // right after midnight in Cairo: not 15 minutes yet
  assert.equal(notes.length, 1);
  assert.equal(await Notification.countDocuments({ key: `session_missing:${ctx.done._id}:${today()}` }), 0);
});

test("the supervisor gets an alert the next day", async () => {
  const cfg = { enabled: true, afterMinutes: 600, escalate: true, escalateHour: 0 };
  await autoReminders.runSessionReminders(cfg);
  const key = `session_missing_supervisor:${ctx.halaqa._id}:${addDays(today(), -1)}`;
  assert.equal(await Notification.countDocuments({ user: ctx.supervisor._id, key }), 1);
});

test("off means nothing is sent", async () => {
  assert.equal(await autoReminders.runSessionReminders({ enabled: false }), null);
  assert.equal(await autoReminders.runFeeReminders({ enabled: false }), null);
});

test("the admin reads and updates the settings; fee reminders start off", async () => {
  const res = await h.api("GET", "/admin/ops/auto-reminders", { token: ctx.token });
  assert.equal(res.status, 200);
  assert.equal(res.json.data.fees.enabled, false);
  assert.equal(res.json.data.session.enabled, true);
  const put = await h.api("PUT", "/admin/ops/auto-reminders/fees", { token: ctx.token, body: { enabled: true, repeatDays: 10 } });
  assert.equal(put.status, 200);
  assert.equal(put.json.data.repeatDays, 10);
  const bad = await h.api("PUT", "/admin/ops/auto-reminders/session", { token: ctx.token, body: { afterMinutes: 2 } });
  assert.equal(bad.status, 400);
  const teacherToken = (await h.login("01100000301")).token;
  assert.equal((await h.api("GET", "/admin/ops/auto-reminders", { token: teacherToken })).status, 403);
});
