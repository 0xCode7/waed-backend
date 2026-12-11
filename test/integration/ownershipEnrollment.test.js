const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("../support/testServer");
const User = require("../../models/userModel");
const Student = require("../../models/studentModel");
const Halaqa = require("../../models/halaqaModel");
const HalaqaReport = require("../../models/halaqaReportModel");
const JoinRequest = require("../../models/joinRequestModel");
const Program = require("../../models/programModel");
const ProgramType = require("../../models/programTypeModel");
const Enrollment = require("../../models/enrollmentModel");
const { today } = require("../../utils/dates");

const ctx = {};
const api = (method, path, token, body) => h.api(method, path, { token, body });

before(async () => {
  await h.start();
  const admin = await h.createUser({ name: "مدير الملكية", phone: "01088880001", role: "admin" });
  const teacher = await h.createUser({ name: "معلم الملكية", phone: "01188880001", role: "teacher" });
  const supervisor = await h.createUser({ name: "مشرف الملكية", phone: "01288880001", role: "supervisor" });
  supervisor.permissions = ["site_content"];
  await supervisor.save();
  const parent = await h.createUser({ name: "ولي أمر قائم", phone: "01088880002", role: "parent" });
  const halaqa = await Halaqa.create({ name: "حلقة الملكية", teacher: teacher._id, supervisor: supervisor._id, active: true, capacity: 10 });
  const student = await Student.create({ fullName: "طالب الملكية", age: 9, gender: "male", parent: parent._id, halaqa: halaqa._id });
  const type = await ProgramType.create({ name: "نوع قبول" });
  const program = await Program.create({ name: "برنامج قبول", type: type._id, status: "open", parentRegistration: true, capacity: 3 });
  const group = await Halaqa.create({ name: "مجموعة القبول", teacher: teacher._id, program: program._id, active: true, capacity: 2 });
  Object.assign(ctx, { admin, teacher, supervisor, parent, halaqa, student, program, group });
  for (const [key, phone] of [["A", admin.phone], ["T", teacher.phone], ["S", supervisor.phone]]) ctx[key] = (await h.login(phone)).token;
});

after(h.stop);

test("مالك تقرير المعلم وحده يعدل المحتوى، والإدارة والمشرف يضيفان ملاحظات منفصلة", async () => {
  const created = await api("POST", "/reports", ctx.T, { halaqa: String(ctx.halaqa._id), date: new Date(), generalTopic: "موضوع أصلي" });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const id = created.json.data._id;
  assert.equal((await api("PATCH", `/reports/${id}`, ctx.A, { generalTopic: "تعديل إداري" })).status, 403);
  assert.equal((await api("POST", `/reports/${id}/follow-ups`, ctx.A, { student: String(ctx.student._id), attendance: "present" })).status, 403);
  assert.equal((await api("PATCH", `/sessions/${id}`, ctx.A, { generalTopic: "تجاوز من واجهة الجلسة" })).status, 403);
  assert.equal((await api("PUT", `/sessions/${id}/students/${ctx.student._id}`, ctx.A, { attendance: "present", overallGrade: "excellent" })).status, 403);
  assert.equal((await api("PATCH", `/reports/${id}`, ctx.T, { generalTopic: "تصحيح المعلم" })).status, 200);
  const note = await api("POST", `/reports/${id}/review-notes`, ctx.S, { text: "يرجى توضيح الواجب", requestCorrection: true });
  assert.equal(note.status, 201, JSON.stringify(note.json));
  assert.equal(note.json.data.correctionStatus, "requested");
  assert.equal((await api("POST", `/reports/${id}/resolve-correction`, ctx.T, {})).status, 200);
  const saved = await HalaqaReport.findById(id).lean();
  assert.equal(saved.generalTopic, "تصحيح المعلم");
  assert.equal(saved.reviewNotes[0].text, "يرجى توضيح الواجب");
});

test("قبول طلب برنامج يربط الموجود، يتحقق من المجموعة، ولا يكرر العضوية", async () => {
  const request = await JoinRequest.create({
    number: 880001, guardianName: ctx.parent.name, phone: ctx.parent.phone, studentName: ctx.student.fullName,
    studentAge: 9, gender: "male", program: ctx.program._id, registrationType: "program",
  });
  assert.equal((await api("PATCH", `/site/join-requests/${request._id}`, ctx.A, { status: "accepted" })).status, 400);
  assert.equal((await api("POST", `/site/join-requests/${request._id}/enroll`, ctx.A, { target: String(ctx.halaqa._id), student: String(ctx.student._id), parent: String(ctx.parent._id) })).status, 400);
  const first = await api("POST", `/site/join-requests/${request._id}/enroll`, ctx.A, { target: String(ctx.group._id), student: String(ctx.student._id), parent: String(ctx.parent._id), joinedAt: today() });
  assert.equal(first.status, 201, JSON.stringify(first.json));
  const again = await api("POST", `/site/join-requests/${request._id}/enroll`, ctx.A, { target: String(ctx.group._id) });
  assert.equal(again.status, 200);
  assert.equal(await Enrollment.countDocuments({ student: ctx.student._id, program: ctx.program._id }), 1);
  assert.equal((await JoinRequest.findById(request._id)).status, "accepted");
});

test("قبول عادي ينشئ الحساب والطالب مرة واحدة ثم يسنده للحلقة", async () => {
  const request = await JoinRequest.create({ number: 880002, guardianName: "ولي جديد آمن", phone: "01088880003", studentName: "طالب جديد آمن", studentAge: 8, gender: "male", registrationType: "regular" });
  const res = await api("POST", `/site/join-requests/${request._id}/enroll`, ctx.A, { target: String(ctx.halaqa._id), joinedAt: today() });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.ok(res.json.data.credentials.temporaryPassword);
  const parent = await User.findOne({ phone: "01088880003" });
  assert.equal(await Student.countDocuments({ parent: parent._id, fullName: "طالب جديد آمن", halaqa: ctx.halaqa._id }), 1);
  assert.equal((await api("POST", `/site/join-requests/${request._id}/enroll`, ctx.A, { target: String(ctx.halaqa._id) })).status, 200);
  assert.equal(await User.countDocuments({ phone: "01088880003" }), 1);
});
