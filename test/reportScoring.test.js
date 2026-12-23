// درجة التقرير التعليمي (Phase 07): البيانات الناقصة لا تُحتسب ضد الطالب، والخصومات محدودة، والإعدادات تُتحقق منها
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scoreRecord, normalize, versionAt, DEFAULT } = require('../utils/reportScoring');
const { longestStreak } = require('../controllers/achievementController');

test('present with full data uses all weights', () => {
  const r = scoreRecord({ attendance: 'present', memorization: { surah: 1, grade: 'excellent' }, review: { surah: 2, grade: 'good' }, overallGrade: 'very_good' }, ['done']);
  // حضور 100×20 + حفظ 100×30 + مراجعة 50×25 + عام 75×15 + واجب 100×10 = 8375 / 100
  assert.equal(r.score, 83.8);
  assert.equal(r.breakdown.filter((b) => b.counted).length, 5);
});

test('missing categories are excluded and their weight redistributed', () => {
  const r = scoreRecord({ attendance: 'present', memorization: { surah: 1, grade: 'excellent' } });
  assert.equal(r.score, 100);
  assert.deepEqual(r.breakdown.filter((b) => b.counted).map((b) => b.key), ['attendance', 'memorization']);
  assert.equal(r.breakdown.find((b) => b.key === 'revision').value, null);
});

test('absence is zero, excused absence is no data', () => {
  assert.equal(scoreRecord({ attendance: 'absent' }).score, 0);
  assert.equal(scoreRecord({ attendance: 'excused' }), null);
  assert.equal(scoreRecord(null), null);
});

test('deductions apply once, are capped and the score is clamped', () => {
  const mistakes = Array.from({ length: 30 }, () => ({ kind: 'hifz' }));
  const r = scoreRecord({ attendance: 'late', memorization: { surah: 1, grade: 'excellent' }, mistakeLog: mistakes });
  assert.equal(r.deducted, DEFAULT.maxDeduction);
  assert.equal(r.capped, true);
  assert.equal(r.score, 80);
  const low = scoreRecord({ attendance: 'late', memorization: { surah: 1, grade: 'repeat' }, mistakeLog: mistakes }, [], { ...DEFAULT, maxDeduction: 100 });
  assert.equal(low.score, 0);
});

test('configuration is validated and versions apply by date', () => {
  assert.throws(() => normalize({ weights: { attendance: 0, memorization: 0, revision: 0, overall: 0, homework: 0 } }), /وزن/);
  assert.throws(() => normalize({ weights: { attendance: 200 } }), /بين/);
  assert.throws(() => normalize({ weights: { attendance: 10 }, min: 90, max: 50 }), /الأدنى/);
  const settings = { versions: [{ version: 1, effectiveFrom: '2026-01-10T00:00:00Z', weights: {} }, { version: 2, effectiveFrom: '2026-03-01T00:00:00Z', weights: {} }] };
  assert.equal(versionAt(settings, '2026-01-01').version, 0);
  assert.equal(versionAt(settings, '2026-02-01').version, 1);
  assert.equal(versionAt(settings, '2026-04-01').version, 2);
});

test('initiative streak counts consecutive days only', () => {
  assert.equal(longestStreak(['2026-01-01', '2026-01-02', '2026-01-04', '2026-01-05', '2026-01-06']), 3);
  assert.equal(longestStreak([]), 0);
});
