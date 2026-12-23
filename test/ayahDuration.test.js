// مدة الآية من ترويسة MP3 (Xing/Info) — بيانات مصطنعة بلا شبكة
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { durationFromHeader, globalAyah } = require('../utils/ayahDuration');

const frame = (frames, { flags = 1, tag = 'Xing', id3 = 0 } = {}) => {
  const id3Header = id3 ? Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0, 0, 0, 0, id3]), Buffer.alloc(id3)]) : Buffer.alloc(0);
  const header = Buffer.from([0xff, 0xfb, 0x90, 0x64]); // MPEG1 Layer3, 44.1kHz
  const side = Buffer.alloc(32);
  const xing = Buffer.alloc(12);
  xing.write(tag, 0, 'latin1'); xing.writeUInt32BE(flags, 4); xing.writeUInt32BE(frames, 8);
  return Buffer.concat([id3Header, header, side, xing, Buffer.alloc(64)]);
};

test('reads the exact duration from the Xing/Info frame count', () => {
  assert.equal(durationFromHeader(frame(233)), 6087); // الفاتحة ١ (العفاسي): 6.03ث في المتصفح
  assert.equal(durationFromHeader(frame(2336, { tag: 'Info' })), 61022);
  assert.equal(durationFromHeader(frame(233, { id3: 20 })), 6087);
});

test('unknown or incomplete headers return null (caller falls back to the floor)', () => {
  assert.equal(durationFromHeader(frame(233, { flags: 0 })), null);
  assert.equal(durationFromHeader(frame(0)), null);
  assert.equal(durationFromHeader(Buffer.from('not an mp3 file at all')), null);
  assert.equal(durationFromHeader(Buffer.alloc(0)), null);
});

test('global ayah numbering matches the CDN files', () => {
  assert.equal(globalAyah(1, 1), 1);
  assert.equal(globalAyah(2, 1), 8);
  assert.equal(globalAyah(114, 6), 6236);
});
