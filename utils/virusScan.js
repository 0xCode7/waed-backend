// فحص فيروسات المرفقات عبر ClamAV daemon (clamd) ببروتوكول INSTREAM — بدون مكتبات خارجية.
// الإعداد: CLAMAV_SOCKET=/var/run/clamav/clamd.ctl  أو  CLAMAV_HOST + CLAMAV_PORT (افتراضي 3310).
// النتيجة: clean | infected | failed. الفشل لا يعني السلامة أبدًا: الملف يبقى مقفولًا ويُعاد فحصه لاحقًا.
// CLAMAV_MODE=off مسموح في التطوير المحلي فقط (يُتجاهل في الإنتاج).
const net = require("net");

const CHUNK = 64 * 1024;
const TIMEOUT_MS = () => Number(process.env.CLAMAV_TIMEOUT_MS) || 60000;

function target() {
  if (process.env.CLAMAV_SOCKET) return { path: process.env.CLAMAV_SOCKET };
  if (process.env.CLAMAV_HOST) return { host: process.env.CLAMAV_HOST, port: Number(process.env.CLAMAV_PORT) || 3310 };
  return null;
}

const devBypass = () => process.env.CLAMAV_MODE === "off" && process.env.NODE_ENV !== "production";

function describe() {
  if (devBypass()) return { configured: false, mode: "dev-bypass" };
  const t = target();
  return t ? { configured: true, mode: t.path ? "socket" : "tcp" } : { configured: false, mode: "none" };
}

// أمر بسيط (PING/VERSION) للتحقق من توفر clamd
function command(cmd) {
  return new Promise((resolve, reject) => {
    const t = target();
    if (!t) return reject(new Error("scanner not configured"));
    const socket = net.createConnection(t);
    let data = "";
    socket.setTimeout(5000, () => socket.destroy(new Error("timeout")));
    socket.on("connect", () => socket.write(`z${cmd}\0`));
    socket.on("data", (chunk) => { data += chunk.toString("utf8"); });
    socket.on("end", () => resolve(data.replace(/\0/g, "").trim()));
    socket.on("error", reject);
  });
}

// يرجع { status: "clean"|"infected"|"failed", result, engine }
function scanBuffer(buffer) {
  if (devBypass()) return Promise.resolve({ status: "clean", result: "dev-bypass (no scan)", engine: "disabled-dev" });
  const t = target();
  if (!t) return Promise.resolve({ status: "failed", result: "scanner_not_configured", engine: null });
  return new Promise((resolve) => {
    const socket = net.createConnection(t);
    let data = "";
    let done = false;
    const finish = (value) => { if (!done) { done = true; socket.destroy(); resolve(value); } };
    socket.setTimeout(TIMEOUT_MS(), () => finish({ status: "failed", result: "timeout", engine: "clamd" }));
    socket.on("error", (error) => finish({ status: "failed", result: `connection: ${error.code || error.message}`, engine: "clamd" }));
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
      if (data.includes("\0")) socket.end();
    });
    socket.on("close", () => {
      const reply = data.replace(/\0/g, "").trim();
      if (/:\s*OK$/.test(reply)) return finish({ status: "clean", result: "OK", engine: "clamd" });
      const found = /:\s*(.+)\s+FOUND$/.exec(reply);
      if (found) return finish({ status: "infected", result: found[1].slice(0, 180), engine: "clamd" });
      return finish({ status: "failed", result: (reply || "no reply").slice(0, 180), engine: "clamd" });
    });
    socket.on("connect", () => {
      socket.write("zINSTREAM\0");
      for (let i = 0; i < buffer.length; i += CHUNK) {
        const part = buffer.subarray(i, i + CHUNK);
        const size = Buffer.alloc(4);
        size.writeUInt32BE(part.length, 0);
        socket.write(size);
        socket.write(part);
      }
      socket.write(Buffer.alloc(4)); // نهاية الملف
    });
  });
}

module.exports = { scanBuffer, command, describe, target };
