const { test } = require("node:test");
const assert = require("node:assert/strict");
const { assertSafeTestDatabase } = require("./support/testServer");

test("test database guard refuses anything that is not a local waed_test_ database", () => {
  assert.throws(() => assertSafeTestDatabase("mongodb+srv://cluster.example.net", "waed_test_x"));
  assert.throws(() => assertSafeTestDatabase("mongodb://db.example.com:27017", "waed_test_x"));
  assert.throws(() => assertSafeTestDatabase("mongodb://user:pw@cluster0.mongodb.net/waed", "waed_test_x"));
  assert.throws(() => assertSafeTestDatabase("mongodb://127.0.0.1:27017", "waed"));
  assert.doesNotThrow(() => assertSafeTestDatabase("mongodb://127.0.0.1:27017", "waed_test_x"));
  assert.doesNotThrow(() => assertSafeTestDatabase("mongodb://localhost:27017/", "waed_test_x"));
});
