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

// كتابة ذرّية: ملف مؤقت .tmp-* ثم rename — الرفع غير المكتمل لا يترك ملفًا بالاسم النهائي (والتنظيف يزيل المؤقت)
async function save(buffer) {
  const key = crypto.randomBytes(24).toString("hex");
  const target = filePath(key);
  const temp = path.join(path.dirname(target), `.tmp-${key}`);
  await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await fsp.writeFile(temp, buffer, { mode: 0o600, flag: "wx" });
  await fsp.rename(temp, target);
  return key;
}

const openRead = (key) => fs.createReadStream(filePath(key));
const readBuffer = (key) => fsp.readFile(filePath(key));
const exists = (key) => fsp.access(filePath(key)).then(() => true, () => false);
const remove = (key) => fsp.rm(filePath(key), { force: true });

// جرد ملفات التخزين للتنظيف: { key|null, path, temp, mtimeMs }
async function listFiles() {
  const root = uploadDir();
  if (!root) return [];
  const out = [];
  let dirs = [];
  try { dirs = await fsp.readdir(root, { withFileTypes: true }); } catch { return []; }
  for (const dir of dirs) {
    if (!dir.isDirectory() || !/^[a-f0-9]{2}$/.test(dir.name)) continue;
    const sub = path.join(root, dir.name);
    for (const name of await fsp.readdir(sub)) {
      const full = path.join(sub, name);
      const stat = await fsp.stat(full).catch(() => null);
      if (!stat?.isFile()) continue;
      const temp = name.startsWith(".tmp-");
      const key = /^[a-f0-9]{48}$/.test(name) ? name : null;
      out.push({ key, path: full, temp, mtimeMs: stat.mtimeMs, size: stat.size });
    }
  }
  return out;
}

const removePath = (full) => {
  // حذف مسار فقط إن كان داخل مجلد التخزين (حماية من أي مسار خاطئ)
  const root = uploadDir();
  if (!root || !path.resolve(full).startsWith(root + path.sep)) throw new Error("refusing to delete outside upload dir");
  return fsp.rm(full, { force: true });
};

module.exports = { uploadDir, enabled, save, openRead, readBuffer, exists, remove, listFiles, removePath };
