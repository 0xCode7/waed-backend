// تقرير الجلسة لغرفة الحلقة + ما يشاركه المعلم مع ولي الأمر.
// تقرير الغرفة يراه كل أولياء أمور الحلقة، فيُبنى من حقول مسموحة فقط:
// لكل طالب حاضر: الجديد والقريبة والبعيدة بتقييمها. «أبطال الفجر» (صلّوا في المسجد جماعة فقط).
// «المطلوب للحلقة القادمة» لكل طالب حاضر (الجديد/الصغرى/الكبرى) زي شيت «المطلوب حفظه».
// عدد الحضور فقط (بدون أسماء الغائبين). لا مجموع الـ50، ولا ملاحظات، ولا درجات السلوك.
const FollowUp = require("../models/studentFollowUpModel");
const Student = require("../models/studentModel");
const User = require("../models/userModel");
const Homework = require("../models/homeworkModel");
const { Initiative, InitiativeEntry } = require("../models/initiativeModel");
const { ATTENDED, sessionDay } = require("./education");
const { achievementsFor } = require("./achievements");

const portionView = (portion) => (portion?.surah
  ? { surah: portion.surah, fromAyah: portion.fromAyah, toAyah: portion.toAyah, ...(portion.toSurah ? { toSurah: portion.toSurah } : {}), ...(portion.extra?.length ? { extra: portion.extra.map(({ surah, fromAyah, toAyah, toSurah }) => ({ surah, fromAyah, toAyah, ...(toSurah ? { toSurah } : {}) })) } : {}), grade: portion.grade || null }
  : null);

// المطلوب القادم لكل طالب من واجبات الجلسة: { memorization, review, farReview, other }
const NEXT_KEYS = { memorization: "memorization", review: "review", far_review: "farReview", other: "other" };
function nextByStudent(homework) {
  const out = new Map();
  for (const item of homework) {
    const key = NEXT_KEYS[item.type];
    if (!key) continue;
    if (!out.has(String(item.student))) out.set(String(item.student), {});
    const portion = item.portion?.surah ? { surah: item.portion.surah, fromAyah: item.portion.fromAyah, toAyah: item.portion.toAyah, ...(item.portion.toSurah ? { toSurah: item.portion.toSurah } : {}), ...(item.portion.extra?.length ? { extra: item.portion.extra.map(({ surah, fromAyah, toAyah, toSurah }) => ({ surah, fromAyah, toAyah, ...(toSurah ? { toSurah } : {}) })) } : {}) } : null;
    out.get(String(item.student))[key] = { portion, description: item.description || null };
  }
  return out;
}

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

// «مبارك الختم»: إنجازات الحفظ في الجلسة دي (ختم جزء أو سورة) من سجل حفظ كل طالب
async function sessionAchievements(session, attended, nameOf, genderOf, photoOf) {
  const withPortion = attended.filter((r) => r.memorization?.surah && nameOf.has(String(r.student)));
  if (!withPortion.length) return [];
  const history = await FollowUp.find({
    student: { $in: withPortion.map((r) => r.student) }, report: { $ne: session._id }, "memorization.surah": { $exists: true },
  }).select("student memorization").lean();
  const byStudent = new Map();
  for (const h of history) {
    const key = String(h.student);
    if (!byStudent.has(key)) byStudent.set(key, []);
    byStudent.get(key).push(h.memorization);
  }
  return withPortion.flatMap((r) => achievementsFor(r.memorization, byStudent.get(String(r.student)) || [])
    .map((a) => ({ student: String(r.student), name: nameOf.get(String(r.student)), gender: genderOf.get(String(r.student)) || null, photoVersion: photoOf.get(String(r.student)) || null, title: a.title })))
    .sort((a, b) => a.name.localeCompare(b.name, "ar"));
}

// بطاقة تقرير الجلسة لغرفة الحلقة
async function buildGroupReport(session, halaqa) {
  const day = sessionDay(session);
  const records = await FollowUp.find({ report: session._id }).select("student attendance memorization review farReview").lean();
  const attended = records.filter((record) => ATTENDED.includes(record.attendance));
  const students = await Student.find({ _id: { $in: attended.map((r) => r.student) } }).select("fullName gender photoVersion").lean();
  const nameOf = new Map(students.map((s) => [String(s._id), s.fullName]));
  const genderOf = new Map(students.map((s) => [String(s._id), s.gender]));
  const photoOf = new Map(students.map((s) => [String(s._id), s.photoVersion || null]));
  const heroes = await fajrHeroIds(attended.map((r) => r.student), day);
  const next = nextByStudent(await Homework.find({ session: session._id, student: { $in: attended.map((r) => r.student) } })
    .select("student type portion description").lean());
  const teacher = session.teacher ? await User.findById(session.teacher).select("name").lean() : null;
  const rows = attended
    .filter((record) => nameOf.has(String(record.student)))
    .map((record) => ({
      student: String(record.student),
      name: nameOf.get(String(record.student)),
      memorization: portionView(record.memorization),
      review: portionView(record.review),
      farReview: portionView(record.farReview),
      next: next.get(String(record.student)) || null,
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
    girls: students.filter((s) => s.gender === "female").length > students.length / 2,
    achievements: await sessionAchievements(session, attended, nameOf, genderOf, photoOf),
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

module.exports = {
  nextByStudent, buildGroupReport, reportText, shareSnapshot, syncParentShares, fajrHeroIds };
