// تحديد نوع الملف الحقيقي من محتواه (magic bytes) — لا نثق في الامتداد ولا في Content-Type المرسل.
// أي نوع غير موجود في القائمة المسموحة يُرفض، ومعه كل الملفات التنفيذية والسكربتات.

const MB = 1024 * 1024;

// kind → الحدود. المدة بالثواني (للصوت والفيديو)
const LIMITS = {
  image: { maxSize: 8 * MB },
  pdf: { maxSize: 15 * MB },
  document: { maxSize: 15 * MB },
  audio: { maxSize: 10 * MB, maxDuration: 15 * 60 },
  voice: { maxSize: 5 * MB, maxDuration: 5 * 60 },
  video: { maxSize: 30 * MB, maxDuration: 3 * 60 },
};

// امتدادات ممنوعة حتى لو المحتوى مر من الفحص (حماية إضافية عند التنزيل)
const BLOCKED_EXT = /\.(exe|msi|bat|cmd|com|scr|pif|cpl|jar|js|mjs|vbs|vbe|wsf|wsh|ps1|psm1|sh|bash|zsh|php|phtml|py|pl|rb|cgi|apk|app|dmg|deb|rpm|dll|so|bin|html?|xhtml|svg|svgz|xml|hta|lnk|reg|iso|img)$/i;

const ascii = (buf, start, end) => buf.subarray(start, end).toString("latin1");
const startsWith = (buf, bytes, offset = 0) => bytes.every((byte, index) => buf[offset + index] === byte);

// يرجّع { mime, kind } أو null
function sniff(buf) {
  if (!buf || buf.length < 12) return null;
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { mime: "image/jpeg", kind: "image" };
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: "image/png", kind: "image" };
  if (ascii(buf, 0, 6) === "GIF87a" || ascii(buf, 0, 6) === "GIF89a") return { mime: "image/gif", kind: "image" };
  if (ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 12) === "WEBP") return { mime: "image/webp", kind: "image" };
  if (ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 12) === "WAVE") return { mime: "audio/wav", kind: "audio" };
  if (ascii(buf, 0, 5) === "%PDF-") return { mime: "application/pdf", kind: "pdf" };
  if (ascii(buf, 4, 8) === "ftyp") {
    const brand = ascii(buf, 8, 12);
    if (/^(M4A |M4B |F4A )/.test(brand)) return { mime: "audio/mp4", kind: "audio" };
    if (/^(heic|heix|mif1|msf1)/.test(brand)) return null; // HEIC غير مدعوم في معظم المتصفحات
    if (brand === "qt  ") return { mime: "video/quicktime", kind: "video" };
    return { mime: "video/mp4", kind: "video" };
  }
  if (startsWith(buf, [0x1a, 0x45, 0xdf, 0xa3])) {
    // WebM/Matroska: نفرق صوت/فيديو حسب وجود مسار فيديو (TrackType=1) في أول جزء
    const head = buf.subarray(0, Math.min(buf.length, 64 * 1024));
    const hasVideo = head.includes(Buffer.from([0x83, 0x81, 0x01]));
    return hasVideo ? { mime: "video/webm", kind: "video" } : { mime: "audio/webm", kind: "audio" };
  }
  if (ascii(buf, 0, 4) === "OggS") return { mime: "audio/ogg", kind: "audio" };
  if (ascii(buf, 0, 3) === "ID3" || (buf[0] === 0xff && [0xfb, 0xf3, 0xf2].includes(buf[1]))) return { mime: "audio/mpeg", kind: "audio" };
  if (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return { mime: "audio/aac", kind: "audio" };
  // مستندات Office الحديثة: ZIP يبدأ بـ [Content_Types].xml (لا نقبل ZIP عام)
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04])) {
    const head = ascii(buf, 0, Math.min(buf.length, 4096));
    if (head.includes("[Content_Types].xml") || head.includes("word/") || head.includes("xl/") || head.includes("ppt/")) {
      if (head.includes("word/")) return { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "document" };
      if (head.includes("xl/")) return { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "document" };
      if (head.includes("ppt/")) return { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", kind: "document" };
      return { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "document" };
    }
  }
  return null;
}

// مدة MP4/MOV من صندوق mvhd (بدون أدوات خارجية). null لو تعذر.
function mp4Duration(buf) {
  const index = buf.indexOf(Buffer.from("mvhd"));
  if (index < 4 || index + 32 > buf.length) return null;
  const version = buf[index + 4];
  try {
    if (version === 1) {
      const timescale = buf.readUInt32BE(index + 24);
      const duration = Number(buf.readBigUInt64BE(index + 28));
      return timescale ? duration / timescale : null;
    }
    const timescale = buf.readUInt32BE(index + 16);
    const duration = buf.readUInt32BE(index + 20);
    return timescale ? duration / timescale : null;
  } catch {
    return null;
  }
}

// اسم آمن للعرض والتنزيل: بدون مسارات أو محارف تحكم
function safeName(raw, fallback) {
  const name = String(raw || "").replace(/[\\/\u0000-\u001f\u007f<>:"|?*]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 150);
  return name || fallback;
}

const EXT = {
  "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp",
  "application/pdf": "pdf", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm",
  "audio/webm": "webm", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/wav": "wav",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};

module.exports = { sniff, mp4Duration, safeName, LIMITS, BLOCKED_EXT, EXT, MB };
