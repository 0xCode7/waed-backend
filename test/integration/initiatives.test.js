// المبادرات (رجال الفجر): الموعد بساعة الخادم، مشاركة واحدة يوميًا، المحاولات، الموافقة، خصوصية الوسائط، والترتيب العادل
process.env.CLAMAV_MODE = "off";
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const User = require("../../models/userModel");
const Notification = require("../../models/notificationModel");
const { InitiativeEntry } = require("../../models/initiativeModel");
const clock = require("../../utils/clock");
const h = require("../support/testServer");

before(h.start);
after(async () => { clock.setNowForTests(null); await h.stop(); });

const ctx = {};
const api = (method, path, token, body) => h.api(method, path, { token, body });
// القاهرة UTC+2 في ديسمبر: 02:00Z = 04:00 محليًا
const at = (iso) => clock.setNowForTests(iso);
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(300)]);
const upload = (id, attempt, token, buffer, extra = {}) => h.api("POST", `/initiatives/${id}/attempts/${attempt.attemptId}/media`, {
  token, rawBody: buffer, headers: { "Content-Type": "application/octet-stream", "X-Attempt-Nonce": attempt.nonce, ...extra },
});

before(async () => {
  await h.start();
  const admin = await h.createUser({ name: "مدير المبادرات", phone: "01000000061", role: "admin" });
  const t1 = await h.createUser({ name: "معلم حلقة أ", phone: "01100000061", role: "teacher" });
  const t2 = await h.createUser({ name: "معلم حلقة ب", phone: "01100000062", role: "teacher" });
  const t3 = await h.createUser({ name: "معلم خارج المبادرة", phone: "01100000063", role: "teacher" });
  const sa = await h.createUser({ name: "شؤون الطلاب", phone: "01100000064", role: "supervisor" });
  await User.updateOne({ _id: sa._id }, { permissions: ["student_affairs"] });
  const p1 = await h.createUser({ name: "ولي أمر أول", phone: "01200000061", role: "parent" });
  const p2 = await h.createUser({ name: "ولي أمر ثان", phone: "01200000062", role: "parent" });
  const p3 = await h.createUser({ name: "ولي أمر ثالث", phone: "01200000063", role: "parent" });
  const su = await h.createUser({ name: "حساب الطالب عمر", phone: "01200000064", role: "student" });
  const hA = await Halaqa.create({ name: "حلقة أ", teacher: t1._id });
  const hB = await Halaqa.create({ name: "حلقة ب", teacher: t2._id });
  const hC = await Halaqa.create({ name: "حلقة ج", teacher: t3._id });
  const c1 = await Student.create({ fullName: "عمر أحمد علي", age: 10, gender: "male", parent: p1._id, halaqa: hA._id, userAccount: su._id });
  const c2 = await Student.create({ fullName: "زياد أحمد علي", age: 8, gender: "male", parent: p1._id, halaqa: hA._id });
  const c3 = await Student.create({ fullName: "يوسف خالد", age: 11, gender: "male", parent: p2._id, halaqa: hB._id });
  const c4 = await Student.create({ fullName: "طالب غير مؤهل", age: 9, gender: "male", parent: p3._id, halaqa: hC._id });
  Object.assign(ctx, { hA, hB, c1, c2, c3, c4, p1, p2 });
  for (const [key, phone] of [["A", "01000000061"], ["T1", "01100000061"], ["T3", "01100000063"], ["SA", "01100000064"],
    ["P1", "01200000061"], ["P2", "01200000062"], ["P3", "01200000063"], ["S1", "01200000064"]]) {
    ctx[key] = (await h.login(phone)).token;
  }
});

describe("initiatives — رجال الفجر", () => {
  test("الإنشاء من القالب الجاهز للمخولين فقط", async () => {
    const denied = await api("POST", "/initiatives", ctx.T1, { preset: "fajr", startDay: "2026-12-01", endDay: "2026-12-31" });
    assert.equal(denied.status, 403);
    const res = await api("POST", "/initiatives", ctx.SA, {
      preset: "fajr", startDay: "2026-12-01", endDay: "2026-12-31", halaqas: [String(ctx.hA._id), String(ctx.hB._id)], status: "active",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.json.data.name, "رجال الفجر");
    assert.deepEqual(res.json.data.window, { opensAt: "00:00", closesAt: "06:00" });
    ctx.id = res.json.data.id;
  });

  test("موافقة ولي الأمر مطلوبة قبل المشاركة", async () => {
    at("2026-12-10T02:00:00Z");
    const res = await api("POST", `/initiatives/${ctx.id}/attempts`, ctx.S1, {});
    assert.equal(res.status, 403);
    assert.equal(res.json.code, "CONSENT_REQUIRED");
    assert.equal((await api("POST", `/initiatives/${ctx.id}/consent`, ctx.P1, { student: String(ctx.c1._id), participate: true, media: true })).status, 200);
    assert.equal((await api("POST", `/initiatives/${ctx.id}/consent`, ctx.P1, { student: String(ctx.c2._id), participate: true, media: false })).status, 200);
    assert.equal((await api("POST", `/initiatives/${ctx.id}/consent`, ctx.P2, { student: String(ctx.c3._id), participate: true, media: false })).status, 200);
    // ولي أمر لا يوافق عن ابن غيره
    assert.equal((await api("POST", `/initiatives/${ctx.id}/consent`, ctx.P2, { student: String(ctx.c1._id), participate: true })).status, 404);
  });

  test("التسجيل بعد 06:00 بتوقيت القاهرة مرفوض (ساعة الخادم)", async () => {
    at("2026-12-10T04:30:00Z"); // 06:30 محليًا
    const res = await api("POST", `/initiatives/${ctx.id}/attempts`, ctx.S1, {});
    assert.equal(res.status, 400);
    assert.equal(res.json.code, "WINDOW_CLOSED");
    at("2026-12-10T03:59:00Z"); // 05:59 محليًا: ما زال مفتوحًا
    const ok = await api("POST", `/initiatives/${ctx.id}/attempts`, ctx.S1, {});
    assert.equal(ok.status, 201);
    // المحاولة لا تتجاوز موعد الإغلاق
    assert.equal(new Date(ok.json.data.expiresAt).toISOString(), "2026-12-10T04:00:00.000Z");
  });

  test("مشاركة بصورة الكاميرا، ومنع إعادة الإرسال والتكرار في نفس اليوم", async () => {
    at("2026-12-10T02:00:00Z");
    const attempt = (await api("POST", `/initiatives/${ctx.id}/attempts`, ctx.S1, {})).json.data;
    assert.match(attempt.code, /^[A-Z2-9]{6}$/);
    ctx.photo = jpeg();
    const up = await upload(ctx.id, attempt, ctx.S1, ctx.photo, { "X-Image-Hash": "ffff0000ffff0000" });
    assert.equal(up.status, 201, JSON.stringify(up.json));
    ctx.mediaId = up.json.data.mediaId;
    const wrongNonce = await upload(ctx.id, { ...attempt, nonce: "x".repeat(32) }, ctx.S1, jpeg());
    assert.equal(wrongNonce.status, 403);
    const body = { attemptId: attempt.attemptId, nonce: attempt.nonce, method: "photo", prayerPlace: "mosque_jamaah" };
    // مكان الصلاة لو أُرسل يجب أن يكون من القائمة (وغيابه مقبول للواجهات القديمة)
    const bad = await api("POST", `/initiatives/${ctx.id}/entries`, ctx.S1, { ...body, prayerPlace: "street" });
    assert.equal(bad.status, 400, JSON.stringify(bad.json));
    const first = await api("POST", `/initiatives/${ctx.id}/entries`, ctx.S1, body);
    assert.equal(first.status, 201, JSON.stringify(first.json));
    assert.equal(first.json.data.status, "approved");
    assert.equal((await api("POST", `/initiatives/${ctx.id}/entries`, ctx.S1, body)).status, 409);
    const again = await api("POST", `/initiatives/${ctx.id}/attempts`, ctx.S1, {});
    assert.equal(again.status, 409);
    assert.equal(again.json.code, "ALREADY_SUBMITTED");
  });

  test("ولي الأمر نيابة عن ابنه: بدون موافقة وسائط يُسمح بالتأكيد الكتابي فقط", async () => {
    at("2026-12-10T02:05:00Z");
    const attempt = (await api("POST", `/initiatives/${ctx.id}/attempts`, ctx.P1, { student: String(ctx.c2._id) })).json.data;
    const up = await upload(ctx.id, attempt, ctx.P1, jpeg());
    assert.equal(up.status, 403);
    assert.equal(up.json.code, "MEDIA_CONSENT_REQUIRED");
    const res = await api("POST", `/initiatives/${ctx.id}/entries`, ctx.P1, { attemptId: attempt.attemptId, nonce: attempt.nonce, method: "declaration", prayerPlace: "mosque_jamaah", declaration: true });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    // ولي أمر آخر لا يشارك عن ابن غيره
    assert.equal((await api("POST", `/initiatives/${ctx.id}/attempts`, ctx.P2, { student: String(ctx.c2._id) })).status, 404);
  });

  test("انتهاء صلاحية المحاولة بعد 10 دقائق", async () => {
    at("2026-12-10T02:00:00Z");
    const attempt = (await api("POST", `/initiatives/${ctx.id}/attempts`, ctx.P2, { student: String(ctx.c3._id) })).json.data;
    at("2026-12-10T02:11:00Z");
    const expired = await api("POST", `/initiatives/${ctx.id}/entries`, ctx.P2, { attemptId: attempt.attemptId, nonce: attempt.nonce, method: "declaration", prayerPlace: "mosque_jamaah", declaration: true });
    assert.equal(expired.status, 400);
    assert.equal(expired.json.code, "ATTEMPT_EXPIRED");
    const fresh = (await api("POST", `/initiatives/${ctx.id}/attempts`, ctx.P2, { student: String(ctx.c3._id) })).json.data;
    const ok = await api("POST", `/initiatives/${ctx.id}/entries`, ctx.P2, { attemptId: fresh.attemptId, nonce: fresh.nonce, method: "declaration", prayerPlace: "mosque_jamaah", declaration: true });
    assert.equal(ok.status, 201);
  });

  test("منع المشاركة نيابة عن الابن عند تعطيلها، ومنع الطالب غير المؤهل", async () => {
    at("2026-12-11T02:00:00Z");
    assert.equal((await api("PATCH", `/initiatives/${ctx.id}`, ctx.SA, { allowParentProxy: false })).status, 200);
    const blocked = await api("POST", `/initiatives/${ctx.id}/attempts`, ctx.P1, { student: String(ctx.c2._id) });
    assert.equal(blocked.status, 403);
    assert.equal((await api("PATCH", `/initiatives/${ctx.id}`, ctx.SA, { allowParentProxy: true })).status, 200);
    assert.equal((await api("POST", `/initiatives/${ctx.id}/attempts`, ctx.P3, { student: String(ctx.c4._id) })).status, 403);
    assert.equal((await api("POST", `/initiatives/${ctx.id}/consent`, ctx.P3, { student: String(ctx.c4._id), participate: true })).status, 403);
    assert.equal((await api("GET", `/initiatives/${ctx.id}/leaderboard`, ctx.P3)).status, 403);
    assert.equal((await api("GET", `/initiatives/${ctx.id}/leaderboard`, ctx.T3)).status, 403);
  });

  test("الملف المكرر يُعلَّم للمراجعة ويُشعَر المراجعون", async () => {
    at("2026-12-11T02:00:00Z");
    const attempt = (await api("POST", `/initiatives/${ctx.id}/attempts`, ctx.S1, {})).json.data;
    assert.equal((await upload(ctx.id, attempt, ctx.S1, ctx.photo, { "X-Image-Hash": "ffff0000ffff0001" })).status, 201);
    const res = await api("POST", `/initiatives/${ctx.id}/entries`, ctx.S1, { attemptId: attempt.attemptId, nonce: attempt.nonce, method: "photo", prayerPlace: "mosque_jamaah" });
    assert.equal(res.json.data.status, "flagged");
    const entry = await InitiativeEntry.findById(res.json.data.id).lean();
    assert.deepEqual(entry.flags.sort(), ["duplicate_file", "similar_image"]);
    ctx.flaggedId = res.json.data.id;
    const sa = await User.findOne({ phone: "01100000064" });
    assert.equal(await Notification.countDocuments({ user: sa._id, type: "initiative" }), 1);
    // يوسف يوم 11 بالتأكيد
    const a3 = (await api("POST", `/initiatives/${ctx.id}/attempts`, ctx.P2, { student: String(ctx.c3._id) })).json.data;
    const r3 = await api("POST", `/initiatives/${ctx.id}/entries`, ctx.P2, { attemptId: a3.attemptId, nonce: a3.nonce, method: "declaration", prayerPlace: "mosque_jamaah", declaration: true });
    ctx.c3Day2 = r3.json.data.id;
  });

  test("وسائط الإثبات للمراجعين فقط", async () => {
    const path = `/initiatives/${ctx.id}/media/${ctx.mediaId}`;
    for (const token of [ctx.P1, ctx.S1, ctx.T1, ctx.P2]) assert.equal((await api("GET", path, token)).status, 403);
    const res = await h.api("GET", path, { token: ctx.SA });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal((await h.api("GET", path, { token: ctx.A })).status, 200);
    assert.equal((await api("GET", `/initiatives/${ctx.id}/entries?status=review`, ctx.T1)).status, 403);
  });

  test("الترتيب: أول 10 بأسماء مختصرة بلا وسائط، ونسبة الحلقة العادلة", async () => {
    at("2026-12-12T06:00:00Z"); // 08:00 محليًا: نافذة اليوم مغلقة فيُحتسب اليوم
    const res = await api("GET", `/initiatives/${ctx.id}/leaderboard?range=all`, ctx.P1);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const data = res.json.data;
    assert.equal(data.elapsedDays, 12); // 1..12 ديسمبر
    assert.deepEqual(data.top.map((r) => [r.rank, r.name, r.points]), [[1, "يوسف خ.", 2], [2, "عمر أ.", 1], [3, "زياد أ.", 1]]);
    assert.ok(!/media|storageKey|sha256/.test(JSON.stringify(data)));
    // الأسماء الكاملة لا تظهر في الترتيب (فقط في "mine" لأبناء ولي الأمر نفسه)
    assert.ok(!/عمر أحمد|يوسف خالد/.test(JSON.stringify({ top: data.top, halaqas: data.halaqas })));
    assert.equal(data.participants, undefined); // ولي الأمر يرى أول 10 فقط (من غير قايمة المشاركين كاملة)
    // حلقة ب: 2 ÷ (1 × 12) = 16.7% ، حلقة أ: 2 ÷ (2 × 12) = 8.3%
    assert.deepEqual(data.halaqas.map((g) => [g.name, g.approved, g.possible, g.rate]), [["حلقة ب", 2, 12, 16.7], ["حلقة أ", 2, 24, 8.3]]);
    assert.equal(data.mine.length, 2);
    const teacher = await api("GET", `/initiatives/${ctx.id}/leaderboard?range=week`, ctx.T1);
    assert.equal(teacher.status, 200);
    assert.equal(teacher.json.data.elapsedDays, 7);
  });

  test("المراجعة: الرفض يتطلب سببًا ويُشعر ولي الأمر، والاعتماد يُحتسب", async () => {
    const path = `/initiatives/${ctx.id}/entries/${ctx.c3Day2}`;
    assert.equal((await api("PATCH", path, ctx.SA, { status: "rejected" })).status, 400);
    assert.equal((await api("PATCH", path, ctx.SA, { status: "rejected", reason: "تم التسجيل بالخطأ" })).status, 200);
    assert.equal(await Notification.countDocuments({ user: ctx.p2._id, type: "initiative" }), 1);
    assert.equal((await api("PATCH", `/initiatives/${ctx.id}/entries/${ctx.flaggedId}`, ctx.SA, { status: "approved" })).status, 200);
    const me = await api("GET", `/initiatives/${ctx.id}/me`, ctx.S1);
    assert.equal(me.status, 200);
    assert.equal(me.json.data.points, 2);
    assert.equal(me.json.data.approvedDays, 2);
    assert.equal(me.json.data.longestStreak, 2);
    const p2view = await api("GET", `/initiatives/${ctx.id}/me?student=${ctx.c3._id}`, ctx.P2);
    assert.equal(p2view.json.data.history.find((x) => x.day === "2026-12-11").reason, "تم التسجيل بالخطأ");
  });

  test("حذف وسائط الإثبات بعد مدة الاحتفاظ (السجل يبقى)", async () => {
    const { purgeExpiredMedia } = require("../../utils/initiativeMedia");
    at("2026-12-20T02:00:00Z");
    assert.equal((await purgeExpiredMedia()).removed, 0);
    at("2026-12-26T02:00:00Z"); // بعد 14 يومًا من الرفع
    assert.equal((await purgeExpiredMedia()).removed, 2);
    assert.equal((await api("GET", `/initiatives/${ctx.id}/media/${ctx.mediaId}`, ctx.SA)).status, 410);
    assert.equal(await InitiativeEntry.countDocuments({ initiative: ctx.id }), 5);
  });
  test("القوالب الجاهزة ولوحة الشرف في غرف الحلقات", async () => {
    const presets = await api("GET", "/initiatives/presets", ctx.SA);
    assert.deepEqual(presets.json.data.map((p) => p.key), ["fajr", "prayers", "wird"]);
    assert.equal((await api("POST", `/initiatives/${ctx.id}/board`, ctx.P1, { range: "all" })).status, 403);
    at("2026-12-12T06:00:00Z");
    const res = await api("POST", `/initiatives/${ctx.id}/board`, ctx.SA, { range: "all" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(Array.isArray(res.json.data.posted));
    // مسودات تكريم الأوائل: مرة واحدة لكل طالب في نفس الفترة
    const first = await api("POST", `/initiatives/${ctx.id}/awards`, ctx.SA, { range: "all", count: 1 });
    assert.equal(first.status, 201, JSON.stringify(first.json));
    assert.ok(first.json.data.created >= 1);
    const again = await api("POST", `/initiatives/${ctx.id}/awards`, ctx.SA, { range: "all", count: 1 });
    assert.equal(again.json.data.created, 0);
    assert.equal((await api("POST", `/initiatives/${ctx.id}/awards`, ctx.T1, { range: "all" })).status, 403);
  });
});
