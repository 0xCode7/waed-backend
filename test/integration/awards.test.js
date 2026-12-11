// التكريم: الصلاحيات، الترشيح من الجلسات المكتملة فقط، الاعتماد قبل النشر، منع التكرار، خصوصية ولي الأمر — بيانات وهمية
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const User = require("../../models/userModel");
const Notification = require("../../models/notificationModel");
const AuditLog = require("../../models/auditLogModel");
const { today, addDays } = require("../../utils/dates");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

const TODAY = today();
const ctx = {};
const api = (method, path, token, body) => h.api(method, path, { token, body });

async function session(day, records, complete = true) {
  const res = await api("POST", "/sessions", ctx.T1, { halaqa: String(ctx.hA._id), date: day });
  const id = res.json.data._id;
  for (const [student, body] of records) {
    const saved = await api("PUT", `/sessions/${id}/students/${student._id}`, ctx.T1, body);
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
  }
  if (complete) assert.equal((await api("PATCH", `/sessions/${id}`, ctx.T1, { status: "completed" })).status, 200);
}

before(async () => {
  await h.start();
  const admin = await h.createUser({ name: "مدير التكريم", phone: "01000000051", role: "admin" });
  const t1 = await h.createUser({ name: "معلم بلا صلاحية", phone: "01100000051", role: "teacher" });
  const t2 = await h.createUser({ name: "شؤون الطلاب", phone: "01100000052", role: "teacher" });
  await User.updateOne({ _id: t2._id }, { permissions: ["student_affairs"] });
  const p1 = await h.createUser({ name: "ولي أمر أول", phone: "01200000051", role: "parent" });
  const p2 = await h.createUser({ name: "ولي أمر ثان", phone: "01200000052", role: "parent" });
  const hA = await Halaqa.create({ name: "حلقة الفرسان", teacher: t1._id, days: [0, 1, 2, 3, 4, 5, 6] });
  const c1 = await Student.create({ fullName: "عمر المتميز", age: 10, gender: "male", parent: p1._id, halaqa: hA._id });
  const c2 = await Student.create({ fullName: "خالد المجتهد", age: 10, gender: "male", parent: p2._id, halaqa: hA._id });
  Object.assign(ctx, { admin, t1, t2, p1, p2, hA, c1, c2 });
  for (const [key, phone] of [["A", "01000000051"], ["T1", "01100000051"], ["T2", "01100000052"], ["P1", "01200000051"], ["P2", "01200000052"]]) {
    ctx[key] = (await h.login(phone)).token;
  }
  for (const offset of [-3, -2, -1]) {
    await session(addDays(TODAY, offset), [
      [c1, { attendance: "present", memorization: { surah: 2, fromAyah: 1, toAyah: 10, grade: "excellent" }, overallGrade: "excellent" }],
      [c2, { attendance: offset === -1 ? "absent" : "present", ...(offset === -1 ? {} : { memorization: { surah: 2, fromAyah: 1, toAyah: 3, grade: "good" } }) }],
    ]);
  }
  // جلسة مفتوحة (غير مكتملة) بحفظ ضخم لخالد — يجب ألا تُحتسب
  await session(TODAY, [[c2, { attendance: "present", memorization: { surah: 2, fromAyah: 1, toAyah: 200, grade: "excellent" } }]], false);
});

const period = () => ({ from: addDays(TODAY, -6), to: TODAY });

test("permissions: teacher without student_affairs is refused, with it allowed; parents never", async () => {
  assert.equal((await api("GET", "/awards/criteria", ctx.T1)).status, 403);
  assert.equal((await api("GET", "/awards/criteria", ctx.P1)).status, 403);
  const ok = await api("GET", "/awards/criteria", ctx.T2);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.data.minSessions, 3);
  assert.equal((await api("GET", "/awards/mine", ctx.T2)).status, 403);
  assert.equal((await api("PUT", "/awards/criteria", ctx.T2, { weights: { attendance: 0, memorization: 0, review: 0, grades: 0, homework: 0 } })).status, 400);
});

test("nominations use completed sessions only and rank fairly", async () => {
  const res = await api("POST", "/awards/nominations", ctx.T2, { type: "halaqa_knight", halaqa: String(ctx.hA._id), ...period() });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const [first, second] = res.json.data.candidates;
  assert.equal(first.student.name, "عمر المتميز");
  assert.equal(first.score, 100);
  assert.equal(first.metrics.memAyahs, 30);
  assert.equal(second.metrics.memAyahs, 6); // الجلسة المفتوحة لم تُحتسب
  assert.equal(second.metrics.recorded, 3);
  const month = await api("POST", "/awards/nominations", ctx.T2, { type: "month_knight", from: addDays(TODAY, -6), to: TODAY });
  assert.equal(month.status, 400); // فارس الشهر لشهر كامل فقط
});

test("draft → approve → publish; duplicates prevented; parent privacy; cancel keeps history", async () => {
  const body = { type: "halaqa_knight", halaqa: String(ctx.hA._id), ...period(), studentId: String(ctx.c1._id), method: "auto" };
  const created = await api("POST", "/awards", ctx.T2, body);
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.data.status, "draft");
  assert.equal(created.json.data.scoreSnapshot.score, 100);
  const id = created.json.data.id;
  assert.equal((await api("POST", "/awards", ctx.T2, { ...body, studentId: String(ctx.c2._id), method: "manual", reason: "اجتهاد" })).status, 409);
  assert.equal((await api("POST", "/awards", ctx.T2, { ...body, method: "manual" })).status, 400); // الاختيار اليدوي يتطلب سببًا
  assert.equal((await api("POST", "/awards", ctx.T2, { ...body, type: "custom" })).status, 400); // عنوان مطلوب

  assert.equal((await api("POST", `/awards/${id}/publish`, ctx.T2)).status, 400); // يجب الاعتماد أولًا
  assert.equal((await api("PATCH", `/awards/${id}`, ctx.T2, { template: { id: "modern", palette: "gold", texts: { headline: "بطل الحلقة" } } })).status, 200);
  assert.equal((await api("PATCH", `/awards/${id}`, ctx.T2, { template: { palette: "#ff0000" } })).status, 400);
  assert.equal((await api("POST", `/awards/${id}/approve`, ctx.T2)).status, 200);
  assert.equal((await api("GET", "/awards/mine", ctx.P1)).json.data.length, 0); // المعتمد غير منشور
  assert.equal((await api("POST", `/awards/${id}/publish`, ctx.T2)).status, 200);

  const mine = await api("GET", "/awards/mine", ctx.P1);
  assert.equal(mine.json.data.length, 1);
  assert.equal(mine.json.data[0].template.texts.headline, "بطل الحلقة");
  assert.equal(mine.json.data[0].scoreSnapshot, undefined); // allowlist: لا درجات منافسة
  assert.equal(mine.json.data[0].history, undefined);
  assert.equal((await api("GET", "/awards/mine", ctx.P2)).json.data.length, 0);
  assert.equal((await api("GET", `/awards/mine?student=${ctx.c1._id}`, ctx.P2)).json.data.length, 0);
  assert.equal(await Notification.countDocuments({ user: ctx.p1._id, type: "award" }), 1);
  assert.equal(await Notification.countDocuments({ user: ctx.p2._id, type: "award" }), 0);

  assert.equal((await api("POST", `/awards/${id}/cancel`, ctx.T2, {})).status, 400); // سبب مطلوب
  assert.equal((await api("POST", `/awards/${id}/cancel`, ctx.T2, { reason: "خطأ في الفترة" })).status, 200);
  assert.equal((await api("GET", "/awards/mine", ctx.P1)).json.data.length, 0);
  const list = await api("GET", "/awards?status=cancelled", ctx.A);
  assert.equal(list.json.data.length, 1); // لا حذف
  assert.equal(list.json.data[0].history.map((x) => x.action).join(","), "create,update,approve,publish,cancel");
  // بعد الإلغاء يمكن إنشاء بديل
  assert.equal((await api("POST", "/awards", ctx.T2, { ...body, studentId: String(ctx.c2._id), method: "manual", reason: "اختيار لجنة" })).status, 201);
  assert.ok(await AuditLog.countDocuments({ action: /^award\./ }) >= 6);
});
