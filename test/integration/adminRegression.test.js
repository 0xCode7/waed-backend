const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const User = require("../../models/userModel");
const h = require("../support/testServer");

before(h.start);
after(h.stop);

const ctx = {};
before(async () => {
  await h.start();
  await h.createUser({ name: "مدير الانحدار", phone: "01000000001", role: "admin" });
  ctx.A = (await h.login("01000000001")).token;
});

describe("admin: users, halaqas, students", () => {
  test("teacher creation validates and normalizes the phone", async () => {
    const invalid = await h.api("POST", "/users", { token: ctx.A, body: { name: "رقم غلط", phone: "123", role: "teacher" } });
    assert.equal(invalid.status, 400);
    const shortPassword = await h.api("POST", "/users", { token: ctx.A, body: { name: "كلمة قصيرة", phone: "01100000003", role: "teacher", password: "abc123" } });
    assert.equal(shortPassword.status, 400);
    const created = await h.api("POST", "/users", { token: ctx.A, body: { name: "معلم الحلقة", phone: "٠١١٠٠٠٠٠٠٠١", gender: "male", role: "teacher" } });
    assert.equal(created.status, 201);
    assert.equal(created.json.data.phone, "01100000001");
    ctx.teacherId = created.json.data._id;
    const duplicate = await h.api("POST", "/users", { token: ctx.A, body: { name: "مكرر", phone: "+201100000001", role: "teacher" } });
    assert.equal(duplicate.status, 400, "same number in another format is a duplicate");
  });

  test("user update normalizes phone and rejects invalid values", async () => {
    const ok = await h.api("PATCH", `/users/${ctx.teacherId}`, { token: ctx.A, body: { phone: "0020 110 000 0002" } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.phone, "01100000002");
    assert.equal((await h.api("PATCH", `/users/${ctx.teacherId}`, { token: ctx.A, body: { phone: "abc" } })).status, 400);
    assert.equal((await h.api("PATCH", `/users/${ctx.teacherId}`, { token: ctx.A, body: { role: "superuser" } })).status, 400);
    assert.equal((await h.api("PATCH", "/users/not-an-id", { token: ctx.A, body: { name: "س" } })).status, 400);
  });

  test("halaqa create and update", async () => {
    const res = await h.api("POST", "/halaqas", { token: ctx.A, body: { name: "حلقة الانحدار", teacher: ctx.teacherId, schedule: "السبت 4 م، الاثنين 4 م" } });
    assert.equal(res.status, 201);
    assert.deepEqual(res.json.data.schedule, ["السبت 4 م", "الاثنين 4 م"]);
    ctx.halaqaId = res.json.data._id;
    const bad = await h.api("POST", "/halaqas", { token: ctx.A, body: { name: "خطأ", teacher: "nope" } });
    assert.equal(bad.status, 400);
  });

  test("student creation creates a parent with a mandatory temp password and links siblings", async () => {
    const first = await h.api("POST", "/students", {
      token: ctx.A,
      body: { fullName: "طالب الانحدار الأول", age: 9, gender: "male", halaqa: ctx.halaqaId, parentPhone: "+20 120 000 0001", parentName: "ولي أمر الانحدار" },
    });
    assert.equal(first.status, 201);
    assert.equal(first.json.data.parent.phone, "01200000001");
    assert.ok(first.json.parentCredentials.temporaryPassword);
    const parent = await User.findById(first.json.data.parent._id);
    assert.equal(parent.passwordChangeRequired, true);

    const sibling = await h.api("POST", "/students", {
      token: ctx.A, body: { fullName: "أخت طالب الانحدار", age: 7, gender: "female", parentPhone: "٠١٢٠٠٠٠٠٠٠١" },
    });
    assert.equal(sibling.status, 201);
    assert.equal(sibling.json.parentCredentials, null);
    assert.equal(sibling.json.data.parent._id, first.json.data.parent._id);
    ctx.studentId = first.json.data._id;
    ctx.parentId = first.json.data.parent._id;

    const teacherPhone = await h.api("POST", "/students", {
      token: ctx.A, body: { fullName: "طالب برقم معلم", age: 8, gender: "male", parentPhone: "01100000002" },
    });
    assert.equal(teacherPhone.status, 400, "staff number cannot become a parent account");
  });

  test("admin can read parent details with children (used by the parent section in the student file)", async () => {
    const res = await h.api("GET", `/users/${ctx.parentId}`, { token: ctx.A });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.children.length, 2);
    assert.equal(res.json.data.password, undefined);
  });

  test("student update and transfer", async () => {
    const res = await h.api("PATCH", `/students/${ctx.studentId}`, { token: ctx.A, body: { halaqa: null, level: "متوسط" } });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.halaqa, null);
    const back = await h.api("PATCH", `/students/${ctx.studentId}`, { token: ctx.A, body: { halaqa: ctx.halaqaId } });
    assert.equal(back.json.data.halaqa.name, "حلقة الانحدار");
  });

  test("admin overview, system and subscriptions endpoints still work", async () => {
    for (const path of ["/admin/overview", "/admin/system", "/admin/subscriptions", "/students", "/halaqas", "/users?role=teacher"]) {
      assert.equal((await h.api("GET", path, { token: ctx.A })).status, 200, path);
    }
  });
});

describe("subscriptions regression", () => {
  test("create, discount, pay, delete payment", async () => {
    const created = await h.api("PUT", `/students/${ctx.studentId}/subscription`, {
      token: ctx.A,
      body: { amount: 200, startDate: "2026-10-01", renewalDate: "2026-10-01", discount: { label: "خصم الأخوة", percent: 10 }, notes: "ملاحظة إدارية" },
    });
    assert.equal(created.status, 200);
    assert.equal(created.json.data.amount, 180);
    assert.equal(created.json.data.notes, "ملاحظة إدارية", "admin still sees notes");

    const paid = await h.api("POST", `/students/${ctx.studentId}/subscription/payments`, { token: ctx.A, body: { amount: 180, monthsCovered: 2 } });
    assert.equal(paid.status, 201);
    assert.equal(paid.json.data.history.length, 1);
    const renewalAfterPay = new Date(paid.json.data.renewalDate);
    assert.equal(renewalAfterPay.getMonth(), 11);

    const badMonths = await h.api("POST", `/students/${ctx.studentId}/subscription/payments`, { token: ctx.A, body: { amount: 10, monthsCovered: 50 } });
    assert.equal(badMonths.status, 400);

    const removed = await h.api("DELETE", `/students/${ctx.studentId}/subscription/payments/${paid.json.data.history[0].id}`, { token: ctx.A });
    assert.equal(removed.status, 200);
    assert.equal(removed.json.data.history.length, 0);
    assert.equal(new Date(removed.json.data.renewalDate).getMonth(), 9);
  });
});
