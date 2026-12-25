// استيراد الطلاب من ملف: معاينة بدون تعديل، ثم إضافة الجاهز بس
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const Halaqa = require("../../models/halaqaModel");
const Student = require("../../models/studentModel");
const User = require("../../models/userModel");
const h = require("../support/testServer");

before(h.start);
after(h.stop);
const ctx = {};

before(async () => {
  const teacher = await h.createUser({ name: "معلم الاستيراد", phone: "01100000401", role: "teacher" });
  ctx.parent = await h.createUser({ name: "ولي أمر موجود", phone: "01200000401", role: "parent" });
  await h.createUser({ name: "أدمن الاستيراد", phone: "01100000402", role: "admin" });
  ctx.halaqa = await Halaqa.create({ name: "حلقة الاستيراد", teacher: teacher._id });
  await Student.create({ fullName: "طالب موجود قبل كده", age: 10, gender: "male", parent: ctx.parent._id, halaqa: ctx.halaqa._id });
  ctx.admin = (await h.login("01100000402")).token;
  ctx.teacher = (await h.login("01100000401")).token;
});

const rows = [
  { fullName: "أحمد محمد علي", halaqa: "الاستيراد", gender: "ذكر", age: "٩", parentPhone: "01200000401" },
  { fullName: "مريم محمد علي", halaqa: "حلقة الاستيراد", gender: "أنثى", age: "11", parentPhone: "01200000499", parentName: "محمد علي" },
  { fullName: "سلمى محمد علي", halaqa: "حلقة الاستيراد", gender: "بنت", age: 7, parentPhone: "01200000499" },
  { fullName: "طالب موجود قبل كده", halaqa: "حلقة الاستيراد", gender: "ذكر", age: 10, parentPhone: "01200000401" },
  { fullName: "ناقص", halaqa: "حلقة مش موجودة", gender: "؟", parentPhone: "123" },
];

test("preview changes nothing and explains each row", async () => {
  const before = await Student.countDocuments();
  const res = await h.api("POST", "/students/import", { token: ctx.admin, body: { rows, preview: true } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.summary, { total: 5, ready: 3, errors: 1, duplicates: 1 });
  assert.equal(res.json.data[0].parent, "existing");
  assert.equal(res.json.data[2].parent, "new"); // same new phone as row 2 → shares the parent
  assert.ok(res.json.data[4].errors.length >= 3);
  assert.equal(await Student.countDocuments(), before);
});

test("import adds only ready rows and creates one account per new parent", async () => {
  const res = await h.api("POST", "/students/import", { token: ctx.admin, body: { rows, preview: false } });
  assert.equal(res.status, 201);
  assert.equal(res.json.summary.created, 3);
  assert.equal(res.json.parentCredentials.length, 1);
  const parent = await User.findOne({ phone: "01200000499" }).lean();
  assert.equal(await Student.countDocuments({ parent: parent._id }), 2);
  const again = await h.api("POST", "/students/import", { token: ctx.admin, body: { rows: rows.slice(0, 1), preview: true } });
  assert.equal(again.json.data[0].status, "duplicate");
});

test("only the admin can import", async () => {
  const res = await h.api("POST", "/students/import", { token: ctx.teacher, body: { rows, preview: true } });
  assert.equal(res.status, 403);
});
