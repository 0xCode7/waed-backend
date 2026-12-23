// الإنجازات (Phase 07): معالم شفافة تُحسب من بيانات موثقة في النظام (بلا تخزين مكرر ولا نقاط مختلطة).
// - استمرارية المبادرات من المشاركات المعتمدة (ذاتية التسجيل: لا تُعرض كتحقق مستقل)
// - واجبات الاستماع المكتملة، والتكريمات المنشورة. النطاق: الطالب لنفسه، ولي الأمر لأبنائه، الطاقم ضمن حلقاتهم.
const Student = require('../models/studentModel');
const Award = require('../models/awardModel');
const { InitiativeEntry } = require('../models/initiativeModel');
const { ListeningAssignment } = require('../models/educationalExpansionModel');
const catchAsync = require('../utils/catchAsync');
const AppError = require('../utils/appError');
const { assertObjectId } = require('../utils/validation');
const { scopedHalaqaIds } = require('../utils/scope');
const { addDays } = require('../utils/dates');

const MILESTONES = {
  streak: [7, 14, 30, 60],
  initiativeDays: [10, 30, 100],
  listening: [1, 5, 20, 50],
  awards: [1, 3, 10],
};

function longestStreak(days) {
  const sorted = [...new Set(days)].sort();
  let best = 0; let run = 0; let prev = null;
  for (const d of sorted) { run = prev && addDays(prev, 1) === d ? run + 1 : 1; best = Math.max(best, run); prev = d; }
  return best;
}

const reached = (list, value) => list.filter((m) => value >= m);
const next = (list, value) => list.find((m) => value < m) ?? null;

async function canSee(user, student) {
  if (user.role === 'admin') return true;
  if (user.role === 'parent') return String(student.parent) === String(user._id);
  if (user.role === 'student') return String(student.userAccount) === String(user._id);
  if (['teacher', 'supervisor'].includes(user.role)) return (await scopedHalaqaIds(user)).some((id) => String(id) === String(student.halaqa));
  return false;
}

// GET /api/achievements/:studentId
exports.forStudent = catchAsync(async (req, res) => {
  // «me» للطالب نفسه (حسابه مرتبط بسجل طالب واحد)
  const student = req.params.studentId === 'me' && req.user.role === 'student'
    ? await Student.findOne({ userAccount: req.user._id }).select('fullName parent userAccount halaqa').lean()
    : await Student.findById(assertObjectId(req.params.studentId, 'الطالب غير صحيح')).select('fullName parent userAccount halaqa').lean();
  if (!student || !(await canSee(req.user, student))) throw new AppError('الطالب غير موجود أو ليس ضمن صلاحياتك', 404);
  const [entries, listening, awards] = await Promise.all([
    InitiativeEntry.find({ student: student._id, status: 'approved' }).select('day initiative').lean(),
    ListeningAssignment.countDocuments({ student: student._id, completedAt: { $exists: true } }),
    Award.countDocuments({ student: student._id, status: 'published' }),
  ]);
  const days = entries.map((e) => e.day);
  const streak = longestStreak(days);
  const total = new Set(days).size;
  const items = [
    ...reached(MILESTONES.streak, streak).map((m) => ({ key: `streak:${m}`, group: 'initiatives', title: `${m} يومًا متتالية في المبادرات`, verified: false })),
    ...reached(MILESTONES.initiativeDays, total).map((m) => ({ key: `days:${m}`, group: 'initiatives', title: `${m} يوم مشاركة معتمدة`, verified: false })),
    ...reached(MILESTONES.listening, listening).map((m) => ({ key: `listening:${m}`, group: 'listening', title: m === 1 ? 'أول واجب استماع مكتمل' : `${m} واجب استماع مكتمل`, verified: true })),
    ...reached(MILESTONES.awards, awards).map((m) => ({ key: `awards:${m}`, group: 'awards', title: m === 1 ? 'أول تكريم' : `${m} تكريمات`, verified: true })),
  ];
  res.json({
    success: true,
    data: {
      student: { id: student._id, fullName: student.fullName },
      stats: { longestStreak: streak, approvedDays: total, listeningCompleted: listening, awards },
      achievements: items,
      next: {
        streak: next(MILESTONES.streak, streak), initiativeDays: next(MILESTONES.initiativeDays, total),
        listening: next(MILESTONES.listening, listening), awards: next(MILESTONES.awards, awards),
      },
      note: 'مشاركات المبادرات يسجلها الطالب أو ولي الأمر وتعتمدها الإدارة؛ لا تمثل تحققًا مستقلًا من الأداء.',
    },
  });
});

module.exports.longestStreak = longestStreak;
