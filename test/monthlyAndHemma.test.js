const test = require("node:test");
const assert = require("node:assert/strict");

const monthStats = require("../utils/monthStats");
const knights = require("../utils/monthlyKnights");
const reportReview = require("../utils/reportReview");
const { helpers: hemma } = require("../controllers/hemmaController");

test("فارس اليوم: أعلى مجموع والتعادل يدخل الكل والصفر لا يُحسب", () => {
  assert.deepEqual(monthStats.sessionKnights([{ student: "a", total: 44 }, { student: "b", total: 47 }, { student: "c", total: 47 }]).sort(), ["b", "c"]);
  assert.deepEqual(monthStats.sessionKnights([{ student: "a", total: 0 }, { student: "b", total: null }]), []);
});

test("المستوى الوصفي والتزام الفجر", () => {
  assert.equal(monthStats.levelOf(95), "ممتاز");
  assert.equal(monthStats.levelOf(85), "جيد جدًا");
  assert.equal(monthStats.levelOf(70), "جيد");
  assert.equal(monthStats.levelOf(40), "ضعيف");
  assert.equal(monthStats.levelOf(null), null);
  assert.equal(monthStats.fajrCommitment(0, 20), "منعدمة");
  assert.equal(monthStats.fajrCommitment(17, 20), "ملتزم");
  assert.equal(monthStats.fajrCommitment(5, 20), "متقطع");
});

test("تلخيص الطالب: المتوسط من الحاضرين فقط والتأخير بعد مهلة الدقائق الخمس", () => {
  const s = monthStats.summarize([
    { attendance: "present", total: 40, minutesLate: 0 },
    { attendance: "late", total: 30, minutesLate: 12 },
    { attendance: "late", total: 35, minutesLate: 4 },
    { attendance: "absent", total: null, minutesLate: null },
  ], { knights: 1, fajrApproved: 3, elapsedDays: 10 });
  assert.equal(s.attended, 3);
  assert.equal(s.absent, 1);
  assert.equal(s.daily.average, 35);
  assert.equal(s.daily.percent, 70);
  assert.equal(s.daily.level, "جيد");
  assert.deepEqual(s.late, { count: 1, averageMinutes: 12 });
  assert.equal(s.fajr.commitment, "متقطع");
  assert.equal(monthStats.chronicLate(s), false);
  assert.equal(monthStats.chronicLate({ attended: 4, late: { count: 2 } }), true);
  assert.equal(monthStats.chronicLate({ attended: 10, late: { count: 3 } }), true);
});

test("ترتيب فرسان الشهر: الحد الأدنى للحضور، كسر التعادل، والتعادل على الحد يدخل", () => {
  const row = (student, average, attended, extra = {}) => ({ student, attended, daily: { average }, knights: 0, fajr: { approvedDays: 0 }, ...extra });
  const rows = [row("a", 45, 10), row("b", 48, 2), row("c", 44, 10), row("d", 44, 10), row("e", 40, 10), row("f", null, 10)];
  assert.deepEqual(knights.rank(rows, { count: 2 }).map((r) => r.student), ["a", "c", "d"]);
  const tie = [row("x", 44, 10, { knights: 3 }), row("y", 44, 10, { knights: 1 })];
  assert.deepEqual(knights.rank(tie, { count: 1 }).map((r) => r.student), ["x"]);
});

test("نطاق الشهر والشهر السابق والاسم", () => {
  assert.deepEqual(knights.monthRange("2026-02"), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(knights.monthRange("2026-12"), { from: "2026-12-01", to: "2026-12-31" });
  assert.equal(knights.previousMonth("2027-01-01"), "2026-12");
  assert.equal(knights.monthLabel("2026-12-01"), "ديسمبر 2026");
});

test("مراجعة التقرير: من يحق له النشر", () => {
  const halaqa = { supervisor: "sup1" };
  assert.equal(reportReview.canPublish({ role: "admin" }, halaqa), true);
  assert.equal(reportReview.canPublish({ role: "supervisor", _id: "sup1" }, halaqa), true);
  assert.equal(reportReview.canPublish({ role: "supervisor", _id: "sup2" }, halaqa), false);
  assert.equal(reportReview.canPublish({ role: "teacher", _id: "t1" }, halaqa), false);
  assert.equal(reportReview.canPublish({ role: "teacher", _id: "t1", permissions: ["student_affairs"] }, halaqa), true);
  assert.equal(reportReview.canPublish(null, halaqa), false);
});

test("يوم الهمة: تنظيف المطلوب وصلاحية الكتابة", () => {
  const allowed = new Set(["s1", "s2"]);
  const items = hemma.parseItems([
    { student: "s1", task: "  حفظ   النبأ " }, { student: "s1", task: "مكرر" }, { student: "s3", task: "خارج الحلقة" }, { student: "s2", task: "" },
  ], allowed);
  assert.deepEqual(items, [{ student: "s1", task: "حفظ النبأ", result: null }]);
  assert.throws(() => hemma.parseItems([{ student: "s1", task: "x", result: "maybe" }], allowed));
  assert.equal(hemma.canWrite({ role: "teacher", _id: "t1" }, { teacher: "t1" }), true);
  assert.equal(hemma.canWrite({ role: "teacher", _id: "t2" }, { teacher: "t1" }), false);
  assert.equal(hemma.canWrite({ role: "supervisor", _id: "s" }, { teacher: "t1", supervisor: "s" }), true);
});
