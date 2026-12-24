// صفحات المصحف تُرسل مضغوطة لمن يدعم الضغط، وبنفس البايتات بعد الفك — بملف وهمي مسجل في الـmanifest
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

test('mushaf pages are gzipped for clients that accept it and stay byte-identical', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mushaf-'));
  process.env.QURAN_MUSHAF_CACHE_DIR = dir;
  const body = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${'<path d="M1 1"/>'.repeat(2000)}</svg>`);
  const entry = require('../data/quran-mushaf-manifest.json').files.find((f) => f.name === 'hafs-kfqc/003.svg');
  Object.assign(entry, { bytes: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex') });
  fs.mkdirSync(path.join(dir, 'hafs-kfqc')); fs.writeFileSync(path.join(dir, entry.name), body);
  const app = require('express')(); app.use('/quran', require('../routes/quranRoutes'));
  const server = app.listen(0, '127.0.0.1'); await new Promise((r) => { server.once('listening', r); });
  try {
    const url = `http://127.0.0.1:${server.address().port}/quran/mushaf/pages/3/svg`;
    const zipped = await fetch(url, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(zipped.headers.get('content-encoding'), 'gzip');
    assert.ok(Number(zipped.headers.get('content-length')) < body.length / 4);
    assert.ok(Buffer.from(await zipped.arrayBuffer()).equals(body));
    const plain = await fetch(url, { headers: { 'Accept-Encoding': 'identity' } });
    assert.equal(plain.headers.get('content-encoding'), null);
    assert.ok(Buffer.from(await plain.arrayBuffer()).equals(body));
  } finally { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true }); }
});
