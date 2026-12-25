// رحلة الزائر: طلب الانضمام حتى القبول، والمبادرة المفتوحة للجميع. حسابات صناعية فقط.
const { test, before, after, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const h = require("../support/testServer");
const clock = require("../../utils/clock");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const User = require("../../models/userModel");
const Program = require("../../models/programModel");
const ProgramType = require("../../models/programTypeModel");
const Enrollment = require("../../models/enrollmentModel");
const JoinRequest = require("../../models/joinRequestModel");
const Guest = require("../../models/initiativeGuestModel");
const { Initiative } = require("../../models/initiativeModel");
const site = require("../../controllers/siteController");

const ctx = {};
const api = (method, path, token, body, headers) => h.api(method, path, { token, body, ...(headers ? { headers } : {}) });
const form = (extra = {}) => ({ guardianName: "ولي أمر تجريبي", phone: "01055550001", studentName: "طالب تجريبي أول", studentAge: 9, gender: "male", deliveryPreference: "online", ...extra });

before(async () => {
  await h.start();
  const admin = await h.createUser({ name: "مدير تجريبي", phone: "01000000091", role: "admin" });
  const teacher = await h.createUser({ name: "معلم تجريبي", phone: "01100000091", role: "teacher" });
  const type = await ProgramType.create({ name: "نوع تجريبي" });
  const program = await Program.create({ name: "برنامج أونلاين تجريبي", type: type._id, deliveryMode: "online", status: "open", teachers: [teacher._id] });
  const online = await Halaqa.create({ name: "حلقة أونلاين", teacher: teacher._id, schedule: "السبت 5م", deliveryMode: "online", capacity: 1, active: true });
  const onsite = await Halaqa.create({ name: "حلقة حضورية", teacher: teacher._id, schedule: "الأحد 5م", deliveryMode: "in_person", active: true });
  const group = await Halaqa.create({ name: "مجموعة البرنامج", teacher: teacher._id, schedule: "الاثنين 5م", deliveryMode: "online", program: program._id, active: true });
  const initiative = await Initiative.create({ name: "مبادرة للجميع", startDay: "2026-12-01", endDay: "2026-12-31", status: "active", publicJoin: true, window: { opensAt: "00:00", closesAt: "23:59" }, createdBy: admin._id });
  const closed = await Initiative.create({ name: "مبادرة الحلقات فقط", startDay: "2026-12-01", endDay: "2026-12-31", status: "active", createdBy: admin._id });
  Object.assign(ctx, { program, online, onsite, group, initiative, closed, A: (await h.login("01000000091")).token, T: (await h.login("01100000091")).token });
  const content = (await api("GET", "/site/content", ctx.A)).json.data.content;
  const saved = await api("PUT", "/site/content", ctx.A, {
    ...content,
    programs: { visible: true, items: [{ program: String(program._id), published: true }] },
    initiatives: { visible: true, items: [initiative, closed].map((i) => ({ initiative: String(i._id), published: true })) },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
});
after(h.stop);
afterEach(() => clock.setNowForTests(null));

const send = async (extra) => { site.resetLimits(); return api("POST", "/site/join-requests", null, form(extra)); };
const idOf = async (res) => String((await JoinRequest.findOne({ number: res.json.data.number }))._id);

test("طلب لأخ بنفس الرقم مقبول، ونفس الاسم مرفوض", async () => {
  const first = await send();
  assert.equal(first.status, 201, JSON.stringify(first.json));
  assert.equal((await send({ studentName: "طالبٌ تجريبى أول" })).status, 409);
  const second = await send({ studentName: "طالب تجريبي ثاني" });
  assert.equal(second.status, 201, JSON.stringify(second.json));
  const rows = await JoinRequest.find({ phone: "01055550001" }).sort("number").lean();
  assert.deepEqual(rows.map((r) => [r.open, r.sibling]), [[true, false], [false, true]]);
  const list = await api("GET", "/site/join-requests?status=open", ctx.A);
  assert.equal(list.json.data.length, 2);
  Object.assign(ctx, { first: await idOf(first), second: await idOf(second), number: first.json.data.number });
});

test("البرنامج الأونلاين فقط يحدد طريقة الدراسة", async () => {
  const res = await send({ phone: "01055550009", studentName: "طالب برنامج", program: String(ctx.program._id), deliveryPreference: "in_person" });
  assert.equal(res.status, 201);
  ctx.programRequest = await idOf(res);
  assert.equal((await JoinRequest.findById(ctx.programRequest)).deliveryPreference, "online");
});

test("متابعة الطلب بالرقمين معًا وبدون أسماء", async () => {
  const ok = await api("POST", "/site/join-requests/track", null, { number: ctx.number, phone: "01055550001" });
  assert.equal(ok.json.data.status, "new");
  assert.ok(!JSON.stringify(ok.json).includes("تجريبي"));
  assert.equal((await api("POST", "/site/join-requests/track", null, { number: ctx.number, phone: "01055550002" })).status, 404);
  assert.equal((await api("POST", "/site/join-requests/track", null, { number: { $gt: 0 }, phone: "01055550001" })).status, 400);
});

test("اختيارات القبول: المناسب أولًا، والصلاحية مطلوبة", async () => {
  assert.equal((await api("GET", `/site/join-requests/${ctx.first}/placement`, ctx.T)).status, 403);
  const { json } = await api("GET", `/site/join-requests/${ctx.first}/placement`, ctx.A);
  assert.equal(json.data.targets[0].name, "حلقة أونلاين");
  assert.equal(json.data.targets.find((t) => t.name === "حلقة حضورية").modeFits, false);
  assert.equal(json.data.parent, null);
});

test("القبول ينشئ الحساب والطالب، والأخ ينضم لنفس ولي الأمر", async () => {
  const res = await api("POST", `/site/join-requests/${ctx.first}/enroll`, ctx.A, { target: String(ctx.online._id), studentName: "طالب تجريبي معدل", studentAge: 10 });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.ok(res.json.data.credentials.temporaryPassword);
  assert.equal(res.json.data.placement.name, "حلقة أونلاين");
  const parent = await User.findOne({ phone: "01055550001" });
  assert.equal((await Student.findOne({ parent: parent._id })).age, 10);
  // الحلقة اكتملت
  assert.equal((await api("POST", `/site/join-requests/${ctx.second}/enroll`, ctx.A, { target: String(ctx.online._id) })).status, 409);
  const place = await api("GET", `/site/join-requests/${ctx.second}/placement`, ctx.A);
  assert.equal(place.json.data.targets.find((t) => t.name === "حلقة أونلاين").full, true);
  assert.equal(place.json.data.children.length, 1);
  // قبول بدون حلقة
  const later = await api("POST", `/site/join-requests/${ctx.second}/enroll`, ctx.A, { later: true });
  assert.equal(later.status, 201, JSON.stringify(later.json));
  assert.equal(later.json.data.credentials, null);
  const kids = await Student.find({ parent: parent._id });
  assert.equal(kids.length, 2);
  assert.equal(kids.filter((k) => !k.halaqa).length, 1);
  assert.equal((await api("POST", `/site/join-requests/${ctx.second}/enroll`, ctx.A, { later: true })).status, 200);
  assert.equal(await Student.countDocuments({ parent: parent._id }), 2);
});

test("قبول برنامج بدون مجموعة ثم تحويل مسار بطلب الإدارة", async () => {
  assert.equal((await api("POST", `/site/join-requests/${ctx.programRequest}/enroll`, ctx.A, { target: String(ctx.onsite._id) })).status, 400);
  const res = await api("POST", `/site/join-requests/${ctx.programRequest}/enroll`, ctx.A, { later: true });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.equal((await Enrollment.findOne({ program: ctx.program._id })).status, "awaiting_group");
  const other = await send({ phone: "01055550010", studentName: "طالب محول", program: String(ctx.program._id) });
  const moved = await api("POST", `/site/join-requests/${await idOf(other)}/enroll`, ctx.A, { target: String(ctx.onsite._id), changePath: true });
  assert.equal(moved.status, 201, JSON.stringify(moved.json));
  assert.equal(moved.json.data.request.registrationType, "regular");
  assert.equal(await Enrollment.countDocuments({ program: ctx.program._id }), 1);
});

test("طالب في حلقة أخرى لا يُنقل بدون تأكيد", async () => {
  const again = await send({ studentName: "طالب تجريبي معدل" });
  const id = await idOf(again);
  const res = await api("POST", `/site/join-requests/${id}/enroll`, ctx.A, { target: String(ctx.onsite._id) });
  assert.equal(res.status, 409);
  assert.equal(res.json.code, "ALREADY_IN_HALAQA");
  assert.equal((await api("POST", `/site/join-requests/${id}/enroll`, ctx.A, { target: String(ctx.onsite._id), moveHalaqa: true })).status, 201);
});

test("مبادرة مفتوحة: انضمام وتسجيل يومي بدون حساب، وبدون كشف أسماء", async () => {
  clock.setNowForTests("2026-12-10T10:00:00Z");
  const base = `/site/initiatives/${ctx.initiative._id}`;
  const pub = await api("GET", "/site/public");
  assert.deepEqual(pub.json.data.initiatives.map((i) => i.openToAll), [true, false]);
  assert.equal((await api("GET", `/site/initiatives/${ctx.closed._id}`)).status, 404);
  assert.equal((await api("POST", `${base}/join`, null, { name: "أ" })).status, 400);
  assert.equal((await api("POST", `${base}/checkin`, null, {})).status, 401);
  const joined = await api("POST", `${base}/join`, null, { name: "زائر تجريبي", phone: "01055550033" });
  assert.equal(joined.status, 201, JSON.stringify(joined.json));
  const head = { "x-participant-token": joined.json.data.token };
  assert.equal((await api("POST", `${base}/checkin`, null, {}, head)).json.data.me.total, 1);
  assert.equal((await api("POST", `${base}/checkin`, null, {}, head)).json.data.me.total, 1);
  clock.setNowForTests("2026-12-11T10:00:00Z");
  assert.equal((await api("POST", `${base}/checkin`, null, {}, head)).json.data.me.streak, 2);
  const seen = await api("GET", base);
  assert.equal(seen.json.data.participants, 1);
  assert.equal(seen.json.data.me, null);
  assert.ok(!JSON.stringify(seen.json).includes("زائر"));
  clock.setNowForTests("2027-01-02T10:00:00Z");
  assert.equal((await api("POST", `${base}/checkin`, null, {}, head)).status, 400);
  // الإدارة فقط ترى المشاركين
  assert.equal((await api("GET", `/initiatives/${ctx.initiative._id}/guests`, ctx.T)).status, 403);
  const guests = await api("GET", `/initiatives/${ctx.initiative._id}/guests`, ctx.A);
  assert.equal(guests.json.data[0].days, 2);
  assert.ok(!JSON.stringify(guests.json).includes("tokenHash"));
  assert.equal((await api("DELETE", `/initiatives/${ctx.initiative._id}/guests/${guests.json.data[0].id}`, ctx.A)).status, 200);
  assert.equal(await Guest.countDocuments(), 0);
});

test("تفعيل مبادرة بدون حلقات متاح للمفتوحة للجميع فقط", async () => {
  const body = { name: "مبادرة جديدة", startDay: "2026-12-01", endDay: "2026-12-31", methods: ["declaration"], halaqas: [], status: "active" };
  assert.equal((await api("POST", "/initiatives", ctx.A, body)).status, 400);
  const res = await api("POST", "/initiatives", ctx.A, { ...body, publicJoin: true });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.equal(res.json.data.publicJoin, true);
});
