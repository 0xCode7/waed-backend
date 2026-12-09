// تخزين مرفقات المحادثات على القرص — خارج مجلد الكود المنشور دائمًا.
// UPLOAD_DIR مطلوب في الإنتاج. بدونه المرفقات معطلة (الرسائل النصية تعمل) بدل الكتابة في مكان غير آمن.
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const os = require("os");
const crypto = require("crypto");

const CODE_DIR = path.resolve(__dirname, "..");

function uploadDir() {
  let dir = process.env.UPLOAD_DIR;
  if (!dir) {
    if (process.env.NODE_ENV === "production") return null;
    dir = path.join(os.tmpdir(), "waed-uploads-dev");
  }
  const resolved = path.resolve(dir);
  // ممنوع داخل مجلد الكود (git reset --hard في النشر + لا تُقدّم أبدًا كملفات ثابتة)
  if (resolved === CODE_DIR || resolved.startsWith(CODE_DIR + path.sep)) return null;
  return resolved;
}

const enabled = () => Boolean(uploadDir());

// المسار من المفتاح فقط (hex عشوائي) — لا يمكن تمرير مسار من المستخدم
function filePath(key) {
  if (!/^[a-f0-9]{48}$/.test(key)) throw new Error("invalid storage key");
  return path.join(uploadDir(), key.slice(0, 2), key);
}

async function save(buffer) {
  const key = crypto.randomBytes(24).toString("hex");
  const target = filePath(key);
  await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await fsp.writeFile(target, buffer, { mode: 0o600, flag: "wx" });
  return key;
}

const openRead = (key) => fs.createReadStream(filePath(key));
const exists = (key) => fsp.access(filePath(key)).then(() => true, () => false);

module.exports = { uploadDir, enabled, save, openRead, exists };
