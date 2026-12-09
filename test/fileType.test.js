// كشف نوع الملف الحقيقي من المحتوى (بدون الثقة في الامتداد)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { sniff, mp4Duration, safeName, BLOCKED_EXT } = require("../utils/fileType");

const pad = (head, n = 64) => Buffer.concat([Buffer.isBuffer(head) ? head : Buffer.from(head, "latin1"), Buffer.alloc(n)]);

test("recognizes allowed types by signature", () => {
  const cases = [
    [pad([0xff, 0xd8, 0xff, 0xe0].map((b) => String.fromCharCode(b)).join("")), "image/jpeg", "image"],
    [pad(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "image/png", "image"],
    [pad("GIF89a"), "image/gif", "image"],
    [pad("RIFF\0\0\0\0WEBPVP8 "), "image/webp", "image"],
    [pad("%PDF-1.7"), "application/pdf", "pdf"],
    [pad("\0\0\0\x18ftypisom"), "video/mp4", "video"],
    [pad("\0\0\0\x18ftypM4A "), "audio/mp4", "audio"],
    [pad("OggS"), "audio/ogg", "audio"],
    [pad("ID3\x04"), "audio/mpeg", "audio"],
    [pad("RIFF\0\0\0\0WAVEfmt "), "audio/wav", "audio"],
    [pad(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from([0x83, 0x81, 0x02])])), "audio/webm", "audio"],
    [pad(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from([0x83, 0x81, 0x01])])), "video/webm", "video"],
    [pad("PK\x03\x04\x14\0\0\0[Content_Types].xml word/document.xml"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "document"],
  ];
  for (const [buf, mime, kind] of cases) assert.deepEqual(sniff(buf), { mime, kind }, mime);
});

test("rejects executables, scripts, html, svg, generic zip and HEIC", () => {
  for (const head of ["MZ\x90\0", "\x7fELF", "#!/bin/sh", "<!doctype html>", "<svg xmlns=", "PK\x03\x04generic.txt", "\0\0\0\x18ftypheic", "<?php echo 1;"]) {
    assert.equal(sniff(pad(head)), null, head);
  }
  assert.equal(sniff(Buffer.from("short")), null);
});

test("blocked extensions and safe names", () => {
  for (const name of ["a.exe", "b.JS", "c.sh", "d.html", "e.svg", "f.bat", "g.apk", "h.php"]) assert.ok(BLOCKED_EXT.test(name), name);
  for (const name of ["صورة.png", "خطة.pdf", "درس.mp4", "تسجيل.webm"]) assert.ok(!BLOCKED_EXT.test(name), name);
  assert.ok(!/[\\/]/.test(safeName("../../etc/passwd", "x")), "no path separators");
  assert.equal(safeName("", "ملف.pdf"), "ملف.pdf");
  assert.equal(safeName("درس\u0000التجويد.pdf", "x"), "درس التجويد.pdf");
});

test("reads MP4 duration from mvhd (version 0)", () => {
  const mvhd = Buffer.alloc(32);
  mvhd.write("mvhd", 0, "latin1");
  mvhd.writeUInt32BE(1000, 16);      // timescale
  mvhd.writeUInt32BE(95000, 20);     // duration → 95s
  const buf = Buffer.concat([Buffer.from("\0\0\0\x18ftypisom", "latin1"), Buffer.alloc(8), Buffer.from([0, 0, 0, 0x6c]), mvhd]);
  assert.equal(mp4Duration(buf), 95);
});
