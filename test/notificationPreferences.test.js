const { test } = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULTS, allows, categoryFor, inQuietHours } = require("../utils/notificationPreferences");

test("each notification category is independent", () => {
  const cases = [
    [{ type: "message", push: { category: "directMessages" } }, "directMessages"],
    [{ type: "message", push: { category: "halaqaMessages" } }, "halaqaMessages"],
    [{ type: "message", push: { category: "programMessages" } }, "programMessages"],
    [{ type: "homework" }, "homework"], [{ type: "request_new" }, "requests"],
    [{ type: "request_new", push: { complaint: true } }, "complaints"], [{ type: "announcement" }, "announcements"],
  ];
  for (const [entry, key] of cases) {
    assert.equal(categoryFor(entry), key);
    assert.equal(allows({ ...DEFAULTS, [key]: false }, entry), false, key);
    assert.equal(allows(DEFAULTS, entry), true, key);
  }
});

test("quiet hours support overnight ranges in Cairo", () => {
  const preferences = { ...DEFAULTS, quietHours: { enabled: true, start: "22:00", end: "07:00" } };
  assert.equal(inQuietHours(preferences, new Date("2026-12-10T21:30:00Z")), true); // 23:30 Cairo
  assert.equal(inQuietHours(preferences, new Date("2026-12-10T10:00:00Z")), false);
});
