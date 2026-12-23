// درجة التقرير التعليمي للطالب في الجلسة (Phase 07) — من حقول التقرير الموجودة فقط، بأوزان قابلة للتعديل وإصدارات تاريخية.
// المبدأ المعتمد (نفس التكريم): المعيار الذي لا توجد له بيانات لا يُحتسب ضد الطالب ويُعاد توزيع وزنه.
// الغياب بعذر = لا بيانات (null)، والغياب بدون عذر = صفر في الحضور. الدرجة منفصلة عن نقاط المبادرات والتكريم.
const Setting = require('../models/settingModel');
const { GRADE_SCORE } = require('./awardScoring');

const KEY = 'reports.scoring';
const CATEGORIES = ['attendance', 'memorization', 'revision', 'overall', 'homework'];
const LABELS = { attendance: 'الحضور', memorization: 'الحفظ الجديد', revision: 'المراجعة', overall: 'الالتزام والأداء العام', homework: 'الواجبات' };
const DEDUCTIONS = ['late', 'hifzMistake', 'tajweedMistake'];
const DEDUCTION_LABELS = { late: 'التأخر', hifzMistake: 'خطأ حفظ', tajweedMistake: 'خطأ تجويد' };

// الإعدادات المبدئية المعتمدة من إدارة المركز (اعتماد Phase 07، 2026-12-23) — قابلة للتعديل من الإدارة كإصدارات جديدة.
// ظهور الدرجة للأسرة يبقى مطفأً افتراضيًا.
const DEFAULT = {
  version: 0, provisional: false,
  weights: { attendance: 20, memorization: 30, revision: 25, overall: 15, homework: 10 },
  deductions: { late: 5, hifzMistake: 2, tajweedMistake: 1 },
  maxDeduction: 20, min: 0, max: 100,
};

const round1 = (n) => Math.round(n * 10) / 10;
const grade = (g) => (GRADE_SCORE[g] ? (GRADE_SCORE[g] / 4) * 100 : null);
const avg = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const HOMEWORK_VALUE = { done: 100, partial: 50, not_done: 0 };

function normalize(input = {}) {
  const num = (v, min, max, label) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label} يجب أن يكون بين ${min} و${max}`);
    return Math.round(n * 10) / 10;
  };
  const weights = Object.fromEntries(CATEGORIES.map((k) => [k, num(input.weights?.[k] ?? 0, 0, 100, `وزن ${LABELS[k]}`)]));
  if (!Object.values(weights).some((w) => w > 0)) throw new Error('يجب أن يكون لمعيار واحد على الأقل وزن أكبر من صفر');
  const deductions = Object.fromEntries(DEDUCTIONS.map((k) => [k, num(input.deductions?.[k] ?? 0, 0, 50, `خصم ${DEDUCTION_LABELS[k]}`)]));
  const min = num(input.min ?? 0, 0, 100, 'الحد الأدنى');
  const max = num(input.max ?? 100, 1, 100, 'الحد الأقصى');
  if (min >= max) throw new Error('الحد الأدنى يجب أن يكون أقل من الأقصى');
  return { weights, deductions, maxDeduction: num(input.maxDeduction ?? 20, 0, 100, 'أقصى خصم'), min, max };
}

// record: سجل المتابعة (attendance, memorization, review, farReview, overallGrade, mistakeLog). homework: حالات واجبات تمت متابعتها في الجلسة.
function scoreRecord(record, homework = [], config = DEFAULT) {
  if (!record?.attendance) return null;
  const values = {
    attendance: record.attendance === 'excused' ? null : record.attendance === 'absent' ? 0 : 100,
    memorization: record.attendance === 'absent' ? null : grade(record.memorization?.grade),
    revision: record.attendance === 'absent' ? null : avg([grade(record.review?.grade), grade(record.farReview?.grade)].filter((x) => x !== null)),
    overall: record.attendance === 'absent' ? null : grade(record.overallGrade),
    homework: avg(homework.map((s) => HOMEWORK_VALUE[s]).filter((x) => x !== undefined)),
  };
  const used = CATEGORIES.filter((k) => config.weights[k] > 0 && values[k] !== null);
  const total = used.reduce((s, k) => s + config.weights[k], 0);
  if (!total) return null;
  const base = used.reduce((s, k) => s + config.weights[k] * values[k], 0) / total;
  const mistakes = record.mistakeLog || [];
  const items = [
    record.attendance === 'late' && config.deductions.late > 0 && { key: 'late', label: DEDUCTION_LABELS.late, count: 1, points: config.deductions.late },
    ...['hifz', 'tajweed'].map((kind) => {
      const key = `${kind}Mistake`; const count = mistakes.filter((m) => m.kind === kind).length;
      return count && config.deductions[key] > 0 && { key, label: DEDUCTION_LABELS[key], count, points: count * config.deductions[key] };
    }),
  ].filter(Boolean);
  const raw = items.reduce((s, d) => s + d.points, 0);
  const deducted = Math.min(raw, config.maxDeduction);
  const score = round1(Math.min(config.max, Math.max(config.min, base - deducted)));
  return {
    score, base: round1(base), deducted: round1(deducted), capped: raw > deducted, version: config.version ?? 0,
    breakdown: CATEGORIES.map((k) => ({
      key: k, label: LABELS[k], weight: config.weights[k], value: values[k] === null ? null : round1(values[k]),
      counted: used.includes(k), effectiveWeight: used.includes(k) ? round1((config.weights[k] / total) * 100) : 0,
    })),
    deductions: items,
  };
}

async function loadScoring() {
  const doc = await Setting.findOne({ key: KEY }).lean();
  const value = doc?.value || {};
  const versions = Array.isArray(value.versions) && value.versions.length ? value.versions : [];
  return { versions, visibleToFamily: value.visibleToFamily === true, current: versions[versions.length - 1] || DEFAULT };
}

// الإصدار الساري وقت الجلسة (يحفظ ثبات الدرجات التاريخية عند تغيير الأوزان)
function versionAt(scoring, date) {
  const t = new Date(date || Date.now()).getTime();
  const list = scoring.versions.filter((v) => new Date(v.effectiveFrom).getTime() <= t);
  return list[list.length - 1] || DEFAULT;
}

module.exports = { KEY, CATEGORIES, LABELS, DEDUCTIONS, DEDUCTION_LABELS, DEFAULT, normalize, scoreRecord, loadScoring, versionAt };
