const test = require('node:test');
const assert = require('node:assert/strict');
const manifest = require('../data/quran-mushaf-manifest.json');

test('verified Hafs KFQC manifest covers every printed page and coordinate file', () => {
  assert.equal(manifest.version, 'v1.1.1');
  assert.match(manifest.source.usageTerms, /qurancomplex\.gov\.sa/);
  assert.equal(manifest.files.length, 604 * 2);
  for (let page = 1; page <= 604; page += 1) {
    const prefix = `hafs-kfqc/${String(page).padStart(3, '0')}`;
    for (const extension of ['svg', 'json']) {
      const file = manifest.files.find((item) => item.name === `${prefix}.${extension}`);
      assert.ok(file, `${prefix}.${extension}`);
      assert.ok(file.bytes > 0);
      assert.match(file.sha256, /^[a-f0-9]{64}$/);
    }
  }
});

test('every page of the other riwayat is pinned by size and fingerprint', () => {
  const { version, files } = require('../data/quran-riwayat-manifest.json');
  assert.equal(version, manifest.version);
  assert.equal(Object.keys(files).length, 604 * 2 * 4);
  for (const riwayah of ['shubah', 'warsh', 'qalon', 'douri']) {
    for (let page = 1; page <= 604; page += 1) {
      for (const extension of ['svg', 'json']) {
        const [bytes, sha256] = files[`${riwayah}-kfqc/${String(page).padStart(3, '0')}.${extension}`];
        assert.ok(bytes > 0);
        assert.match(sha256, /^[a-f0-9]{64}$/);
      }
    }
  }
});
