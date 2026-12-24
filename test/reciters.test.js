const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const reciters = require('../utils/reciters');
const { ayahDurationMs } = require('../utils/ayahDuration');

const realFetch = global.fetch;
after(() => { global.fetch = realFetch; });
const source = (count, extra = {}) => Array.from({ length: count }, (_, i) => ({ ayah: i + 1, start_time: 5000 + i * 1000, end_time: 5900 + i * 1000, ...extra[i + 1] }));
const status = (code) => (error) => error.statusCode === code;

test('catalog is large, unique and keeps the edition format used by assignments', () => {
  assert.ok(reciters.catalog.length > 150);
  assert.equal(new Set(reciters.catalog.map((x) => x.id)).size, reciters.catalog.length);
  assert.equal(new Set(reciters.catalog.map((x) => `${x.riwayah}|${x.name}|${x.style}|${x.note || ''}`)).size, reciters.catalog.length, 'names are distinguishable');
  for (const row of reciters.catalog) {
    assert.match(row.id, /^ar\.[a-z0-9._-]+$/i);
    assert.equal(row.folder, undefined);
  }
  for (const row of require('../data/quran-reciters.json')) assert.match(row.folder, /^https:\/\/cdn\.mp3quran\.net\/audio\/[a-z0-9/-]+\/$/);
});

test('timings are validated and the opening basmala belongs to the first ayah', () => {
  const ok = reciters.parseTimings([{ ayah: 0, start_time: 0, end_time: 4000 }, ...source(3)], 3);
  assert.deepEqual(ok, [[0, 5900], [6000, 6900], [7000, 7900]]);
  assert.equal(reciters.parseTimings(source(2), 3), null, 'missing ayah');
  assert.equal(reciters.parseTimings(source(3, { 2: { start_time: 5000 } }), 3), null, 'not increasing');
  assert.equal(reciters.parseTimings({ error: 'x' }, 3), null);
});

test('timings are cached, limited to known reciters and surahs, and never cache a failure', async () => {
  let calls = 0; let reply = () => { throw new Error('down'); };
  global.fetch = async () => { calls += 1; return reply(); };
  await assert.rejects(reciters.timings('ar.mp3quran.123', 112), status(502));
  reply = () => ({ ok: true, json: async () => source(4) });
  const [a, b] = await Promise.all([reciters.timings('ar.mp3quran.123', 112), reciters.timings('ar.mp3quran.123', 112)]);
  assert.equal(a, b); assert.equal(calls, 2);
  assert.match(a.url, /^https:\/\/cdn\.mp3quran\.net\/.+\/112\.mp3$/);
  assert.equal(await ayahDurationMs('ar.mp3quran.123', 112, 2), 900);
  assert.equal(calls, 2);
  for (const args of [['ar.mp3quran.999999', 1], ['https://evil.test', 1], ['ar.mp3quran.123', 115], ['ar.mp3quran.123', NaN]]) await assert.rejects(reciters.timings(...args), status(400));
  const partial = reciters.catalog.find((x) => x.surahs);
  const missing = Array.from({ length: 114 }, (_, i) => i + 1).find((n) => !partial.surahs.includes(n));
  await assert.rejects(reciters.timings(partial.id, missing), status(404));
  assert.equal(calls, 2);
});

test('other riwayat use their own ayah numbering, readable from the edition alone', async () => {
  for (const riwayah of ['shubah', 'warsh', 'qalon', 'douri']) assert.ok(reciters.catalog.filter((x) => x.riwayah === riwayah).length >= 3, riwayah);
  for (const row of reciters.catalog) assert.equal(reciters.riwayahOf(row.id), row.riwayah);
  assert.equal(reciters.ayahCountOf('ar.mp3quran.123', 2), 286);
  assert.equal(reciters.ayahCountOf('ar.alafasy', 2), 286);
  assert.equal(reciters.ayahCountOf('ar.mp3quran.warsh.120', 2), 285);
  assert.equal(reciters.ayahCountOf('ar.mp3quran.shubah.305', 2), 286);
  const { ayahCountIn } = require('../utils/riwayat');
  const total = (r) => Array.from({ length: 114 }, (_, i) => ayahCountIn(r, i + 1)).reduce((a, b) => a + b, 0);
  assert.deepEqual(['hafs', 'shubah', 'warsh', 'qalon', 'douri'].map(total), [6236, 6236, 6214, 6214, 6218]);
  assert.equal(reciters.hasSurah('ar.mp3quran.douri.269', 67), false);
  assert.equal(reciters.hasSurah('ar.mp3quran.warsh.120', 67), true);
  assert.equal(reciters.hasSurah('ar.mp3quran.120', 67), false, 'the riwayah is part of the edition');
  assert.equal(reciters.hasSurah('ar.husary', 67), true, 'older saved editions stay valid');
  // الزلزلة: 9 آيات عند ورش و8 عند حفص
  global.fetch = async () => ({ ok: true, json: async () => source(8) });
  await assert.rejects(reciters.timings('ar.mp3quran.warsh.120', 99), status(404));
  global.fetch = async () => ({ ok: true, json: async () => source(9) });
  assert.equal((await reciters.timings('ar.mp3quran.warsh.120', 99)).ayahs.length, 9);
});
