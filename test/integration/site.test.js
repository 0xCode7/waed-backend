// الموقع العام: المحتوى المنشور فقط، طلبات الانضمام (Spam/تكرار/تحقق)، الإشعارات، الصلاحيات، الصور — بيانات وهمية فقط
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const os = require("os");
const path = require("path");

process.env.UPLOAD_DIR = path.join(os.tmpdir(), `waed-site-test-${process.pid}`);
process.env.CLAMAV_MODE = "off";

const h = require("../support/testServer");
const ProgramType = require("../../models/programTypeModel");
const Program = require("../../models/programModel");
const User = require("../../models/userModel");
const JoinRequest = require("../../models/joinRequestModel");
const Notification = require("../../models/notificationModel");
const SiteMedia = require("../../models/siteMediaModel");
const { Initiative } = require("../../models/initiativeModel");
const site = require("../../controllers/siteController");

before(h.start);
after(async () => { await h.stop(); require("fs").rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true }); });

const ctx = {};
const api = (method, p, token, body, extra = {}) => h.api(method, p, { token, body, ...extra });
// PNG صغيرة صالحة (1x1)
const PNG = Buffer.from("89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8CFC0F01F0005000201E2B7A4A40000000049454E44AE426082", "hex");

before(async () => {
  await h.start();
  const admin = await h.createUser({ name: "مدير الموقع", phone: "01000000071", role: "admin" });
  const teacher = await h.createUser({ name: "معلم بدون صلاحية", phone: "01100000071", role: "teacher" });
  const editor = await h.createUser({ name: "مشرف محرر الموقع", phone: "01100000072", role: "supervisor" });
  editor.permissions = ["site_content"];
  await editor.save();
  const parent = await h.createUser({ name: "ولي أمر", phone: "01200000071", role: "parent" });
  const type = await ProgramType.create({ name: "دورة تجويد" });
  const pPub = await Program.create({ name: "برنامج التجويد للصغار", description: "وصف البرنامج", type: type._id, deliveryMode: "online", status: "open", parentRegistration: true, requirements: "سري داخلي", teachers: [teacher._id] });
  const pHidden = await Program.create({ name: "برنامج غير منشور", type: type._id, status: "running" });
  const initiative = await Initiative.create({ name: "مبادرة عامة", description: "وصف المبادرة", startDay: "2026-12-01", endDay: "2026-12-31", status: "active", createdBy: admin._id });
  Object.assign(ctx, { admin, teacher, editor, parent, pPub, pHidden, initiative });
  for (const [key, phone] of [["A", "01000000071"], ["T", "01100000071"], ["E", "01100000072"], ["P", "01200000071"]]) {
    ctx[key] = (await h.login(phone)).token;
  }
});

describe("الصلاحيات", () => {
  test("المعلم بدون صلاحية وولي الأمر ممنوعان، والمحرر والإدارة مسموحان", async () => {
    assert.equal((await api("GET", "/site/content", ctx.T)).status, 403);
    assert.equal((await api("GET", "/site/content", ctx.P)).status, 403);
    assert.equal((await api("GET", "/site/join-requests", ctx.P)).status, 403);
    assert.equal((await api("GET", "/site/content")).status, 401);
    assert.equal((await api("GET", "/site/content", ctx.E)).status, 200);
    assert.equal((await api("GET", "/site/content", ctx.A)).status, 200);
  });
});

describe("المحتوى العام", () => {
  test("الافتراضي: لا أقسام مخترعة", async () => {
    const res = await api("GET", "/site/public");
    assert.equal(res.status, 200);
    assert.equal(res.json.data.about, null);
    assert.deepEqual(res.json.data.programs, []);
    assert.deepEqual(res.json.data.news, []);
    assert.equal(res.json.data.contact, null);
    assert.equal(res.json.data.stats, null); // «واعد بالأرقام» مخفي لحد ما الإدارة تفعّله
  });

  test("يعرض المنشور والظاهر فقط وبحقول آمنة", async () => {
    const up = await h.api("POST", "/site/media", { token: ctx.A, rawBody: PNG, headers: { "Content-Type": "image/png" } });
    assert.equal(up.status, 201, JSON.stringify(up.json));
    assert.equal(up.json.data.scanStatus, "clean");
    ctx.imageId = up.json.data.id;
    const up2 = await h.api("POST", "/site/media", { token: ctx.A, rawBody: PNG, headers: { "Content-Type": "image/png" } });
    ctx.draftImage = up2.json.data.id;
    const bad = await h.api("POST", "/site/media", { token: ctx.A, rawBody: Buffer.from("<svg onload=alert(1)></svg>.........."), headers: { "Content-Type": "image/svg+xml" } });
    assert.equal(bad.status, 415);

    const res = await api("PUT", "/site/content", ctx.E, {
      hero: { visible: true, title: "مركز واعد", subtitle: "تعليم القرآن", imageId: ctx.imageId },
      about: { visible: false, text: "نص مخفي" },
      programs: { visible: true, items: [
        { program: String(ctx.pPub._id), published: true, summary: "ملخص عام", imageId: ctx.imageId, imageAlt: "غلاف برنامج التجويد", order: 2 },
        { program: String(ctx.pHidden._id), published: false },
      ] },
      initiatives: { visible: true, items: [
        { initiative: String(ctx.initiative._id), published: true, imageId: ctx.imageId, imageAlt: "غلاف المبادرة", order: 1 },
      ] },
      news: { visible: true, items: [
        { title: "خبر منشور", body: "تفاصيل", day: "2026-12-01", published: true },
        { title: "خبر مسودة", body: "لم ينشر", published: false, imageId: ctx.draftImage },
      ] },
      faq: { visible: true, items: [{ q: "سؤال؟", a: "جواب" }, { q: "بدون جواب" }] },
      contact: { visible: true, phone: "01000000000", mapUrl: "javascript:alert(1)", socials: { facebook: "https://facebook.com/x" } },
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const pub = (await api("GET", "/site/public")).json.data;
    assert.equal(pub.hero.title, "مركز واعد");
    assert.equal(pub.hero.image, `/site/media/${ctx.imageId}`);
    assert.equal(pub.about, null);
    assert.equal(pub.programs.length, 1);
    assert.equal(pub.programs[0].name, "برنامج التجويد للصغار");
    assert.equal(pub.programs[0].summary, "ملخص عام");
    assert.equal(pub.programs[0].openForRegistration, true);
    assert.equal(pub.programs[0].image, `/site/media/${ctx.imageId}`);
    assert.equal(pub.programs[0].imageAlt, "غلاف برنامج التجويد");
    assert.equal(pub.programs[0].requirements, undefined);
    assert.equal(pub.programs[0].teachers, undefined);
    assert.equal(pub.initiatives.length, 1);
    assert.equal(pub.initiatives[0].name, "مبادرة عامة");
    assert.equal(pub.initiatives[0].imageAlt, "غلاف المبادرة");
    assert.equal(pub.initiatives[0].participants, undefined);
    assert.deepEqual(pub.news.map((n) => n.title), ["خبر منشور"]);
    assert.equal(pub.faq.length, 1);
    assert.equal(pub.contact.mapUrl, "");
    assert.ok(!JSON.stringify(pub).includes("نص مخفي"));
  });

  test("برنامج غير موجود أو مدخل غير صالح يُرفض", async () => {
    const res = await api("PUT", "/site/content", ctx.A, { programs: { visible: true, items: [{ program: "64b000000000000000000000", published: true }] } });
    assert.equal(res.status, 400);
  });

  test("الصور: تُعرض المنشورة السليمة فقط", async () => {
    const ok = await fetch(`http://127.0.0.1:${h.port()}/api/site/media/${ctx.imageId}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cross-origin-resource-policy"), "cross-origin");
    assert.equal(ok.headers.get("content-type"), "image/png");
    // صورة في خبر غير منشور
    assert.equal((await api("GET", `/site/media/${ctx.draftImage}`)).status, 404);
    // صورة منشورة لكن الفحص لم ينجح
    await SiteMedia.updateOne({ _id: ctx.imageId }, { scanStatus: "failed" });
    assert.equal((await api("GET", `/site/media/${ctx.imageId}`)).status, 404);
    assert.equal((await api("GET", "/site/public")).json.data.hero.image, null);
    await SiteMedia.updateOne({ _id: ctx.imageId }, { scanStatus: "clean" });
  });
});

describe("صورة البرنامج", () => {
  const upload = async () => (await h.api("POST", "/site/media", { token: ctx.A, rawBody: PNG, headers: { "Content-Type": "image/png" } })).json.data.id;
  const publish = (imageId) => api("PUT", "/site/content", ctx.A, { programs: { visible: true, items: [{ program: String(ctx.pPub._id), published: true, imageId }] } });
  const publicImage = async () => (await api("GET", "/site/public")).json.data.programs[0].image;

  test("الإدارة تضيفها وتغيّرها وتزيلها، وتظهر في اللوحة والموقع ولأولياء الأمور", async () => {
    const [first, second] = [await upload(), await upload()];
    const path = `/programs/${ctx.pPub._id}`;
    assert.equal((await api("GET", `/site/media/${first}`)).status, 404, "غير مستخدمة بعد");
    assert.equal((await api("PATCH", path, ctx.T, { imageId: first })).status, 403);
    assert.equal((await api("PATCH", path, ctx.A, { imageId: "x" })).status, 400);
    assert.equal((await api("PATCH", path, ctx.A, { imageId: "64b000000000000000000000" })).status, 400);

    assert.equal((await api("PATCH", path, ctx.A, { imageId: first })).status, 200);
    const url = `/site/media/${first}`;
    assert.equal((await api("GET", path, ctx.A)).json.data.image, url);
    assert.equal((await api("GET", "/programs", ctx.A)).json.data.find((p) => p._id === String(ctx.pPub._id)).image, url);
    assert.equal((await api("GET", "/programs", ctx.A)).json.data.find((p) => p._id === String(ctx.pHidden._id)).image, null);
    assert.equal((await api("GET", "/parent/programs", ctx.P)).json.data.open[0].image, url);
    assert.equal((await fetch(`http://127.0.0.1:${h.port()}/api${url}`)).status, 200);

    // الموقع: صورة البرنامج، إلا لو اختيرت صورة مختلفة للعرض
    assert.equal((await publish(null)).status, 200);
    assert.equal(await publicImage(), url);
    assert.equal((await publish(second)).status, 200);
    assert.equal(await publicImage(), `/site/media/${second}`);
    await publish(null);

    // تعديل حقل آخر لا يمس الصورة
    await api("PATCH", path, ctx.A, { goal: "هدف" });
    assert.equal(await publicImage(), url);
    await SiteMedia.updateOne({ _id: first }, { scanStatus: "failed" });
    assert.equal(await publicImage(), null, "لا تظهر قبل نجاح الفحص");
    await SiteMedia.updateOne({ _id: first }, { scanStatus: "clean" });

    await api("PATCH", path, ctx.A, { imageId: second });
    assert.equal((await api("GET", url)).status, 404, "القديمة لم تعد متاحة");
    await api("PATCH", path, ctx.A, { imageId: null });
    assert.equal(await publicImage(), null);
  });
});

describe("طلبات الانضمام", () => {
  const valid = { guardianName: "ولي أمر جديد", phone: "01011112222", studentName: "طالب جديد", studentAge: 8, gender: "male", deliveryPreference: "online" };

  test("تحقق المدخلات", async () => {
    site.resetLimits();
    assert.equal((await api("POST", "/site/join-requests", null, { ...valid, phone: "123" }, { ip: "10.9.0.1" })).status, 400);
    assert.equal((await api("POST", "/site/join-requests", null, { ...valid, guardianName: "a" }, { ip: "10.9.0.1" })).status, 400);
    assert.equal((await api("POST", "/site/join-requests", null, { ...valid, studentAge: 200 }, { ip: "10.9.0.1" })).status, 400);
    assert.equal((await api("POST", "/site/join-requests", null, { ...valid, program: String(ctx.pHidden._id) }, { ip: "10.9.0.1" })).status, 400);
  });

  test("honeypot لا يحفظ شيئًا", async () => {
    site.resetLimits();
    const res = await api("POST", "/site/join-requests", null, { ...valid, website: "http://spam" }, { ip: "10.9.0.2" });
    assert.equal(res.status, 201);
    assert.equal(await JoinRequest.countDocuments(), 0);
  });

  test("إنشاء طلب + إشعار الإدارة والمحرر فقط + بدون حساب", async () => {
    site.resetLimits();
    const usersBefore = await User.countDocuments();
    const res = await api("POST", "/site/join-requests", null, { ...valid, phone: "+201011112222", program: String(ctx.pPub._id) }, { ip: "10.9.0.3" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.ok(Number.isInteger(res.json.data.number));
    assert.equal(await User.countDocuments(), usersBefore);
    const saved = await JoinRequest.findOne().lean();
    assert.equal(saved.phone, "01011112222");
    assert.equal(saved.status, "new");
    const notes = await Notification.find({ type: "join_request" }).lean();
    const recipients = notes.map((n) => String(n.user)).sort();
    assert.deepEqual(recipients, [String(ctx.admin._id), String(ctx.editor._id)].sort());
    assert.ok(!notes[0].body.includes("01011112222"));
    ctx.requestId = String(saved._id);
  });

  test("التكرار: طلب مفتوح لنفس الرقم → 409", async () => {
    site.resetLimits();
    const res = await api("POST", "/site/join-requests", null, valid, { ip: "10.9.0.4" });
    assert.equal(res.status, 409);
    assert.equal(await JoinRequest.countDocuments(), 1);
  });

  test("حد الطلبات لكل IP", async () => {
    site.resetLimits();
    let last;
    for (let i = 0; i < 6; i += 1) {
      last = await api("POST", "/site/join-requests", null, { ...valid, phone: `0101111300${i}` }, { ip: "10.9.0.5" });
    }
    assert.equal(last.status, 429);
  });

  test("متابعة الطلب: حالة + ملاحظة داخلية + سجل تدقيق", async () => {
    assert.equal((await api("PATCH", `/site/join-requests/${ctx.requestId}`, ctx.T, { status: "contacted" })).status, 403);
    assert.equal((await api("PATCH", `/site/join-requests/${ctx.requestId}`, ctx.E, { status: "bogus" })).status, 400);
    const res = await api("PATCH", `/site/join-requests/${ctx.requestId}`, ctx.E, { status: "contacted", internalNote: "اتصلنا به" });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.status, "contacted");
    assert.equal(res.json.data.history.at(-1).to, "contacted");
    const list = await api("GET", "/site/join-requests?status=open&q=طالب", ctx.A);
    assert.equal(list.status, 200);
    assert.ok(list.json.data.some((r) => r._id === ctx.requestId));
    // بعد الإغلاق يمكن إرسال طلب جديد لنفس الرقم
    await api("PATCH", `/site/join-requests/${ctx.requestId}`, ctx.A, { status: "archived" });
    site.resetLimits();
    assert.equal((await api("POST", "/site/join-requests", null, valid, { ip: "10.9.0.6" })).status, 201);
    const AuditLog = require("../../models/auditLogModel");
    assert.ok(await AuditLog.exists({ action: "site.join_request_update" }));
    assert.ok(await AuditLog.exists({ action: "site.content_update" }));
  });

  test("إيقاف استقبال الطلبات", async () => {
    await api("PUT", "/site/content", ctx.A, { join: { enabled: false } });
    site.resetLimits();
    assert.equal((await api("POST", "/site/join-requests", null, { ...valid, phone: "01099998888" }, { ip: "10.9.0.7" })).status, 403);
  });
});

describe("واعد بالأرقام", () => {
  test("أعداد بس من غير أسماء، وبتظهر بعد التفعيل", async () => {
    const content = (await api("GET", "/site/content", ctx.A)).json.data.content;
    const saved = await api("PUT", "/site/content", ctx.A, { ...content, stats: { visible: true } });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    const stats = (await api("GET", "/site/public")).json.data.stats;
    assert.deepEqual(Object.keys(stats).sort(), ["halaqas", "memorizedAyahs", "sessions", "students"]);
    for (const v of Object.values(stats)) assert.equal(typeof v, "number");
  });
});
