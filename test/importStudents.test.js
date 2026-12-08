const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizePhone,
  isEgyptianPhone,
  parseAge,
  normalizeGender,
} = require("../scripts/importStudents");

// أرقام وهمية فقط — لا تُنسخ أرقام من ملفات التسجيل الحقيقية إلى المستودع
test("normalizes Egyptian parent phone numbers", () => {
  assert.equal(normalizePhone(1200000101), "01200000101");
  assert.equal(normalizePhone("01200 000 102"), "01200000102");
  assert.equal(normalizePhone("‭٠ ١٢٠ ٠٠٠٠١٠٣‬"), "01200000103");
  assert.equal(normalizePhone("+20 12 3456 7890"), "01234567890");
  assert.equal(normalizePhone("+20 50 0000104"), "0500000104");
  assert.equal(normalizePhone("0500000104"), "0500000104");
  assert.equal(isEgyptianPhone("01234567890"), true);
  assert.equal(isEgyptianPhone("0500000104"), true);
  assert.equal(isEgyptianPhone("12345"), false);
});

test("normalizes numeric and Arabic student ages", () => {
  assert.equal(parseAge(14), 14);
  assert.equal(parseAge("٧سنوات"), 7);
  assert.equal(parseAge("١٢ سنه"), 12);
  assert.equal(parseAge("عشر سنوات"), 10);
  assert.equal(parseAge("سبع سنوات"), 7);
});

test("normalizes Arabic gender values", () => {
  assert.equal(normalizeGender("ذكر"), "male");
  assert.equal(normalizeGender("أنثى"), "female");
});
