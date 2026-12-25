// إحصاءات الفترة من تقييم اليوم (50 درجة) — أساس فرسان/نجمات الشهر، والتقرير الشهري، وتقرير الإدارة.
// المصدر: الجلسات المكتملة فقط + مشاركات الفجر المعتمدة. الدوال النقية بالأسفل قابلة للاختبار بدون قاعدة بيانات.
const FollowUp = require("../models/studentFollowUpModel");
const Halaqa = require("../models/halaqaModel");
const { Initiative, InitiativeEntry } = require("../models/initiativeModel");
const daily = require("./dailyEvaluation");
const { ATTENDED } = require("./education");
const { effectiveKnights } = require("./halaqaKnight");

const round1 = (n) => Math.round(n * 10) / 10;

// المستوى الوصفي من متوسط النسبة (زي التقرير الشهري في شيت المركز)
function levelOf(percent) {
  if (percent === null || percent === undefined) return null;
  if (percent >= 90) return "ممتاز";
  if (percent >= 80) return "جيد جدًا";
  if (percent >= 65) return "جيد";
  if (percent >= 50) return "مقبول";
  return "ضعيف";
}

// التزام الفجر: أيام معتمدة ÷ أيام الفترة المنقضية
function fajrCommitment(approvedDays, elapsedDays) {
  if (!elapsedDays) return null;
  if (!approvedDays) return "منعدمة";
  return approvedDays / elapsedDays >= 0.8 ? "ملتزم" : "متقطع";
}

// فرسان الجلسة: أعلى مجموع بين الحاضرين (التعادل يشمل الكل). rows = [{ student, total }]
function sessionKnights(rows) {
  const scored = rows.filter((row) => Number.isFinite(row.total) && row.total > 0);
  if (!scored.length) return [];
  const top = Math.max(...scored.map((row) => row.total));
  return scored.filter((row) => row.total === top).map((row) => String(row.student));
}

// تلخيص طالب واحد من نتائجه اليومية: days = [{ total, max, minutesLate, attendance }]
function summarize(days, { knights = 0, fajrApproved = 0, elapsedDays = 0 } = {}) {
  const attended = days.filter((d) => ATTENDED.includes(d.attendance));
  const scored = attended.filter((d) => Number.isFinite(d.total));
  const average = scored.length ? round1(scored.reduce((n, d) => n + d.total, 0) / scored.length) : null;
  const percent = average === null ? null : round1((average / daily.MAX_TOTAL) * 100);
  const late = attended.filter((d) => Number.isFinite(d.minutesLate) && d.minutesLate > daily.ON_TIME_GRACE_MINUTES);
  return {
    sessions: days.length,
    attended: attended.length,
    absent: days.filter((d) => d.attendance === "absent").length,
    excused: days.filter((d) => d.attendance === "excused").length,
    daily: { average, max: daily.MAX_TOTAL, percent, level: levelOf(percent), count: scored.length },
    late: { count: late.length, averageMinutes: late.length ? Math.round(late.reduce((n, d) => n + d.minutesLate, 0) / late.length) : 0 },
    knights,
    fajr: { approvedDays: fajrApproved, commitment: fajrCommitment(fajrApproved, elapsedDays) },
  };
}

// متأخر بشكل دائم: 3 مرات فأكثر، أو نصف الحضور فأكثر (مع حضور مرتين على الأقل)
const chronicLate = (summary) => summary.late.count >= 3 || (summary.attended >= 2 && summary.late.count / summary.attended >= 0.5);

// مشاركات الفجر في الفترة: Map(student → Map(day → { status, place }))
async function fajrInRange(studentIds, from, to) {
  const out = new Map();
  if (!studentIds.length) return out;
  const initiatives = await Initiative.find({ preset: "fajr" }).select("_id").lean();
  if (!initiatives.length) return out;
  const entries = await InitiativeEntry.find({
    initiative: { $in: initiatives.map((i) => i._id) }, student: { $in: studentIds }, day: { $gte: from, $lte: to },
  }).select("student day status prayerPlace").lean();
  for (const entry of entries) {
    const key = String(entry.student);
    if (!out.has(key)) out.set(key, new Map());
    const current = out.get(key).get(entry.day);
    if (!current || (entry.status === "approved" && current.status !== "approved")) {
      out.get(key).set(entry.day, { status: entry.status, place: entry.prayerPlace || null });
    }
  }
  return out;
}

// الحساب الكامل لحلقات في فترة: Map(halaqaId → { halaqa, sessions, students: Map(studentId → summary + days) })
async function statsFor(halaqaIds, from, to, { todayDay } = {}) {
  const { sessionsInPeriod } = require("../controllers/educationController");
  const halaqas = await Halaqa.find({ _id: { $in: halaqaIds } }).select("name startTime supervisor teacher").lean();
  const sessions = (await sessionsInPeriod({ halaqa: { $in: halaqas.map((h) => h._id) } }, from, to)).filter((s) => s.status !== "open");
  const records = sessions.length
    ? await FollowUp.find({ report: { $in: sessions.map((s) => s._id) } })
      .select("report student attendance arrivedAt memorization review farReview evaluation").lean()
    : [];
  const fajr = await fajrInRange([...new Set(records.map((r) => String(r.student)))], from, to);
  const sessionById = new Map(sessions.map((s) => [String(s._id), s]));
  const halaqaById = new Map(halaqas.map((h) => [String(h._id), h]));
  const end = todayDay && todayDay < to ? todayDay : to;
  const elapsedDays = Math.max(0, Math.round((new Date(`${end}T12:00:00Z`) - new Date(`${from}T12:00:00Z`)) / 86400000) + 1);

  // نتيجة كل سجل + فرسان كل جلسة
  const bySession = new Map();
  for (const record of records) {
    const session = sessionById.get(String(record.report));
    const halaqa = halaqaById.get(String(session?.halaqa));
    if (!session || !halaqa) continue;
    const f = fajr.get(String(record.student))?.get(session.day);
    const result = daily.computeDaily(record, { startTime: halaqa.startTime, fajr: f });
    const row = { student: String(record.student), day: session.day, attendance: record.attendance, total: result?.total ?? null, minutesLate: result?.minutesLate ?? null };
    if (!bySession.has(String(session._id))) bySession.set(String(session._id), []);
    bySession.get(String(session._id)).push(row);
  }
  const knightCount = new Map();
  for (const [sessionId, rows] of bySession) {
    const session = sessionById.get(sessionId);
    for (const id of effectiveKnights(session, rows, sessionKnights)) knightCount.set(id, (knightCount.get(id) || 0) + 1);
  }

  const out = new Map(halaqas.map((h) => [String(h._id), { halaqa: h, sessions: 0, students: new Map() }]));
  for (const [sessionId, rows] of bySession) {
    const group = out.get(String(sessionById.get(sessionId).halaqa));
    group.sessions += 1;
    for (const row of rows) {
      if (!group.students.has(row.student)) group.students.set(row.student, []);
      group.students.get(row.student).push(row);
    }
  }
  for (const group of out.values()) {
    for (const [studentId, days] of group.students) {
      const approved = [...(fajr.get(studentId)?.values() || [])].filter((e) => e.status === "approved").length;
      group.students.set(studentId, { ...summarize(days, { knights: knightCount.get(studentId) || 0, fajrApproved: approved, elapsedDays }), days });
    }
  }
  return out;
}

module.exports = { statsFor, summarize, sessionKnights, levelOf, fajrCommitment, chronicLate, fajrInRange };
