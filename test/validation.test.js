const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parsePhone, assertPassword, assertObjectId, hasOperatorKeys } = require("../utils/validation");

test("parsePhone normalizes supported Egyptian formats", () => {
  for (const value of ["01012345678", "+201012345678", "00201012345678", "٠١٠١٢٣٤٥٦٧٨", "۰۱۰۱۲۳۴۵۶۷۸", "010 1234 5678", "010-1234-5678", "1012345678"]) {
    assert.equal(parsePhone(value), "01012345678", value);
  }
  assert.equal(parsePhone("+20 2 2345 6789"), "0223456789");
});

test("parsePhone rejects non-strings, invalid and oversized values", () => {
  for (const value of [null, undefined, {}, [], { $ne: null }, "123", "0".repeat(40), "01312345678"]) {
    assert.throws(() => parsePhone(value), JSON.stringify(value));
  }
});

test("password policy: 8..128 characters, strings only", () => {
  assert.throws(() => assertPassword("short"));
  assert.throws(() => assertPassword(12345678));
  assert.throws(() => assertPassword("x".repeat(129)));
  assert.equal(assertPassword("LongEnough1"), "LongEnough1");
});

test("assertObjectId accepts only 24-hex strings", () => {
  assert.throws(() => assertObjectId({ $ne: null }));
  assert.throws(() => assertObjectId("123456789012"));
  assert.equal(assertObjectId("507f1f77bcf86cd799439011"), "507f1f77bcf86cd799439011");
});

test("hasOperatorKeys detects nested $ and dotted keys", () => {
  assert.equal(hasOperatorKeys({ a: 1, b: [{ c: "x" }] }), false);
  assert.equal(hasOperatorKeys({ phone: { $ne: null } }), true);
  assert.equal(hasOperatorKeys({ list: [{ deep: { $gt: "" } }] }), true);
  assert.equal(hasOperatorKeys({ "a.b": 1 }), true);
});
