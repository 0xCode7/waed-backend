const { test, before, after, beforeEach, describe } = require("node:test");
const assert = require("node:assert/strict");
const os = require("os");
const h = require("../support/testServer");
const app = require("../../app");
const limiter = require("../../utils/rateLimiter");

before(h.start);
after(h.stop);
beforeEach(() => h.resetLimits());

before(async () => {
  await h.start();
  await h.createUser({ name: "ولي أمر البروكسي", phone: "01200000021", role: "parent" });
});

const wrongLogin = (headers, baseUrl) => fetch(`${baseUrl}/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify({ phone: "01200000021", password: "wrong-password" }),
});

describe("trust proxy", () => {
  test("only loopback proxies are trusted", () => {
    const trust = app.get("trust proxy fn");
    assert.equal(trust("127.0.0.1", 0), true);
    assert.equal(trust("::1", 0), true);
    // nginx يتصل غالبًا بسيرفر مستمع على :: فيظهر العنوان بصيغة IPv4-mapped
    assert.equal(trust("::ffff:127.0.0.1", 0), true);
    assert.equal(trust("::ffff:203.0.113.10", 0), false);
    assert.equal(trust("203.0.113.10", 0), false);
    assert.equal(trust("10.0.0.5", 0), false);
  });

  test("behind nginx ($proxy_add_x_forwarded_for) a client cannot rotate spoofed X-Forwarded-For values", async () => {
    // nginx يضيف عنوان العميل الحقيقي في آخر القائمة؛ القيم اللي قبله يكتبها العميل نفسه
    const realClient = "198.51.100.77";
    const base = `http://127.0.0.1:${h.port()}/api`;
    let last;
    for (let i = 0; i < 6; i += 1) {
      last = await wrongLogin({ "X-Forwarded-For": `203.0.113.${i + 1}, ${realClient}` }, base);
    }
    assert.equal(last.status, 429);
  });
});

// عنوان الشبكة المحلي للجهاز (ليس loopback) لمحاكاة عميل يتصل مباشرة بمنفذ الـBackend
function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) if (item.family === "IPv4" && !item.internal) return item.address;
  }
  return null;
}

describe("direct connection to the backend port", () => {
  test("a client that bypasses nginx cannot spoof its IP with X-Forwarded-For", async (t) => {
    const address = lanAddress();
    if (!address) return t.skip("no non-loopback interface available");
    const server = await new Promise((resolve) => {
      const s = app.listen(0, address, () => resolve(s));
    });
    try {
      const base = `http://${address}:${server.address().port}/api`;
      let last;
      for (let i = 0; i < 6; i += 1) {
        last = await wrongLogin({ "X-Forwarded-For": `203.0.113.${i + 50}` }, base);
      }
      assert.equal(last.status, 429, "spoofed header must be ignored for non-proxy clients");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("limiter memory bounds", () => {
  test("number of stored counters is capped (RATE_LIMIT_MAX_KEYS)", () => {
    const previous = process.env.RATE_LIMIT_MAX_KEYS;
    process.env.RATE_LIMIT_MAX_KEYS = "10";
    try {
      for (let i = 0; i < 50; i += 1) limiter.recordLoginFailure({ ip: `192.0.2.${i}` }, `0120000${String(i).padStart(4, "0")}`);
      assert.ok(limiter.size() <= 10, `size=${limiter.size()}`);
    } finally {
      if (previous === undefined) delete process.env.RATE_LIMIT_MAX_KEYS;
      else process.env.RATE_LIMIT_MAX_KEYS = previous;
    }
  });

  test("counters reset after a successful login for that account and network", async () => {
    const ip = h.nextIp();
    for (let i = 0; i < 4; i += 1) {
      await h.api("POST", "/auth/login", { body: { phone: "01200000021", password: "wrong" }, ip });
    }
    const ok = await h.api("POST", "/auth/login", { body: { phone: "01200000021", password: "Password123" }, ip });
    assert.equal(ok.status, 200);
    for (let i = 0; i < 4; i += 1) {
      const res = await h.api("POST", "/auth/login", { body: { phone: "01200000021", password: "wrong" }, ip });
      assert.equal(res.status, 401, "counter was reset by the successful login");
    }
  });
});
