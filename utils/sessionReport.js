// تقرير الجلسة لغرفة الحلقة + ما يشاركه المعلم مع ولي الأمر.
// تقرير الغرفة يراه كل أولياء أمور الحلقة، فيُبنى من حقول مسموحة فقط:
// لكل طالب حاضر: الجديد والقريبة والبعيدة بتقييمها. «أبطال الفجر» (صلّوا في المسجد جماعة فقط).
// عدد الحضور فقط (بدون أسماء الغائبين). لا مجموع الـ50، ولا ملاحظات، ولا درجات السلوك.
const FollowUp = require("../models/studentFollowUpModel");
const Student = require("../models/studentModel");
const User = require("../models/userModel");
const { Initiative, InitiativeEntry } = require("../models/initiativeModel");
const { ATTENDED, sessionDay } = require("./education");

const portionView = (portion) => (portion?.surah
  ? { surah: portion.surah, fromAyah: portion.fromAyah, toAyah: portion.toAyah, grade: portion.grade || null }
  : null);

async function fajrHeroIds(studentIds, day) {
  if (!studentIds.length) return new Set();
  const initiatives = await Initiative.find({ preset: "fajr" }).select("_id").lean();
  if (!initiatives.length) return new Set();
  const entries = await InitiativeEntry.find({
    initiative: { $in: initiatives.map((item) => item._id) }, student: { $in: studentIds }, day,
    status: "approved", prayerPlace: "mosque_jamaah",
  }).select("student").lean();
  return new Set(entries.map((entry) => String(entry.student)));
}

// بطاقة تقرير الجلسة لغرفة الحلقة
async function buildGroupReport(session, halaqa) {
  const day = sessionDay(session);
  const records = await FollowUp.find({ report: session._id }).select("student attendance memorization review farReview").lean();
  const attended = records.filter((record) => ATTENDED.includes(record.attendance));
  const students = await Student.find({ _id: { $in: attended.map((r) => r.student) } }).select("fullName").lean();
  const nameOf = new Map(students.map((s) => [String(s._id), s.fullName]));
  const heroes = await fajrHeroIds(attended.map((r) => r.student), day);
  const teacher = session.teacher ? await User.findById(session.teacher).select("name").lean() : null;
  const rows = attended
    .filter((record) => nameOf.has(String(record.student)))
    .map((record) => ({
      student: String(record.student),
      name: nameOf.get(String(record.student)),
      memorization: portionView(record.memorization),
      review: portionView(record.review),
      farReview: portionView(record.farReview),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "ar"));
  return {
    session: String(session._id),
    day,
    halaqa: halaqa.name,
    teacher: teacher?.name || null,
    topic: session.generalTopic || null,
    attendance: { present: attended.length, recorded: records.length },
    students: rows,
    fajrHeroes: rows.filter((row) => heroes.has(row.student)).map((row) => row.name),
  };
}

const reportText = (report) => `📋 تقرير حلقة ${report.halaqa} — ${report.day} · حضر ${report.attendance.present} من ${report.attendance.recorded}`;

// ما يشاركه المعلم مع ولي الأمر (لقطة وقت الإنهاء/التعديل): ملاحظة السلوك و/أو التقييم الكامل
function shareSnapshot(record, dailyResult) {
  const out = {};
  if (record.shareBehavior && record.evaluation?.behaviorNote) {
    out.behavior = { points: record.evaluation.behavior ?? null, note: record.evaluation.behaviorNote };
  }
  if (record.shareReport && dailyResult) {
    out.report = {
      total: dailyResult.total,
      max: dailyResult.max,
      items: dailyResult.items.map((item) => ({ key: item.key, label: item.label, points: item.points, max: item.max })),
    };
  }
  return Object.keys(out).length ? { ...out, at: new Date() } : null;
}

// تحديث لقطات المشاركة لسجلات الجلسة (عند الإنهاء أو تعديل جلسة مكتملة). يرجع الطلاب الذين تغيّر لهم شيء.
async function syncParentShares(session, halaqa, dailyBy, records) {
  const changed = [];
  for (const record of records) {
    if (!ATTENDED.includes(record.attendance)) continue;
    const snapshot = shareSnapshot(record, dailyBy.get(String(record.student)));
    const before = record.sharedWithParent ? JSON.stringify({ ...record.sharedWithParent, at: undefined }) : null;
    const after = snapshot ? JSON.stringify({ ...snapshot, at: undefined }) : null;
    if (before === after) continue;
    await FollowUp.updateOne({ _id: record._id }, snapshot ? { $set: { sharedWithParent: snapshot } } : { $unset: { sharedWithParent: 1 } });
    if (snapshot) changed.push({ student: record.student, snapshot });
  }
  return changed;
}

module.exports = { buildGroupReport, reportText, shareSnapshot, syncParentShares, fajrHeroIds };
