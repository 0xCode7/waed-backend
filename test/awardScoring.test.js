// ترشيح التكريم: أرقام متوقعة مسبقًا (إعادة توزيع الأوزان، عدم الأهلية، التعادل)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { scoreGroup, rank, normalizeCriteria, DEFAULT_CRITERIA } = require("../utils/awardScoring");

const rec = (attendance, extra = {}) => ({ attendance, ...extra });
const mem = (from, to, grade) => ({ surah: 2, fromAyah: from, toAyah: to, ...(grade ? { grade } : {}) });

function group(students) {
  const recordsBy = new Map(); const homeworkBy = new Map();
  students.forEach((s) => { recordsBy.set(s.id, s.records || []); homeworkBy.set(s.id, s.homework || []); });
  return [students.map(({ id, name }) => ({ id, name })), recordsBy, homeworkBy];
}

test("weights are renormalized over criteria with data; missing data is never negative", () => {
  const [students, r, h] = group([
    { id: "A", name: "أ", records: [1, 2, 3, 4].map((i) => rec("present", { memorization: mem(i * 5 - 4, i * 5), overallGrade: "excellent" })), homework: [{ status: "done" }, { status: "done" }, { status: "pending" }] },
    { id: "B", name: "ب", records: [
      rec("present", { memorization: mem(1, 5), overallGrade: "good" }),
      rec("present", { memorization: mem(6, 10), overallGrade: "good" }),
      rec("late", { review: { surah: 1, fromAyah: 1, toAyah: 6 }, overallGrade: "good" }),
      rec("absent"),
    ] },
    { id: "C", name: "ج", records: [rec("present"), rec("present")] },
  ]);
  const scored = scoreGroup(students, r, h, DEFAULT_CRITERIA);
  const A = scored.find((x) => x.student.id === "A");
  const B = scored.find((x) => x.student.id === "B");
  const C = scored.find((x) => x.student.id === "C");
  assert.equal(A.score, 100); // الحضور+الحفظ+التقييم+الواجبات = 100%، المراجعة مستبعدة
  assert.equal(A.breakdown.find((b) => b.key === "review").counted, false);
  assert.equal(A.breakdown.find((b) => b.key === "attendance").effectiveWeight, 35.3); // 30/85
  assert.equal(B.score, 66.7); // (30*.75 + 25*.5 + 15*1 + 20*.5) / 90
  assert.equal(B.metrics.homeworkRate, null);
  assert.equal(C.eligible, false);
  assert.match(C.ineligibleReason, /الحد الأدنى 3/);
  const ranked = rank(scored);
  assert.deepEqual(ranked.candidates.map((c) => c.student.id), ["A", "B"]);
  assert.equal(ranked.ineligible.length, 1);
  assert.equal(ranked.topTie, false);
});

test("partial homework counts half; tie-break by attendance; full tie flagged for manual choice", () => {
  const criteria = { weights: { attendance: 0, memorization: 0, review: 0, grades: 100, homework: 0 }, minSessions: 1 };
  const [students, r, h] = group([
    { id: "D", name: "د", records: [rec("present", { overallGrade: "excellent" }), rec("present"), rec("present"), rec("absent")] },
    { id: "E", name: "هـ", records: [rec("present", { overallGrade: "excellent" }), rec("present")] },
    { id: "F", name: "و", records: [rec("present", { overallGrade: "excellent" }), rec("present")] },
  ]);
  const ranked = rank(scoreGroup(students, r, h, criteria));
  assert.deepEqual(ranked.candidates.map((c) => [c.student.id, c.score]), [["E", 100], ["F", 100], ["D", 100]]);
  assert.equal(ranked.candidates[0].tie, true); // E وF متطابقان تمامًا
  assert.equal(ranked.candidates[2].tie, false);
  assert.equal(ranked.candidates[2].tieBroken, true); // D حُسم بالحضور
  assert.equal(ranked.topTie, true);

  const [s2, r2, h2] = group([{ id: "G", name: "ز", records: [rec("present")], homework: [{ status: "done" }, { status: "partial" }, { status: "not_done" }, { status: "pending" }] }]);
  const g = scoreGroup(s2, r2, h2, { weights: { attendance: 0, memorization: 0, review: 0, grades: 0, homework: 10 }, minSessions: 1 })[0];
  assert.equal(g.score, 50); // (1 + 0.5 + 0) / 3
});

test("criteria validation", () => {
  assert.throws(() => normalizeCriteria({ weights: { attendance: 0, memorization: 0, review: 0, grades: 0, homework: 0 } }), /وزن أكبر من صفر/);
  assert.throws(() => normalizeCriteria({ weights: { attendance: 120 } }), /من 0 إلى 100/);
  assert.throws(() => normalizeCriteria({ minSessions: 0 }), /الحد الأدنى/);
  assert.deepEqual(normalizeCriteria({}).weights, DEFAULT_CRITERIA.weights);
});
