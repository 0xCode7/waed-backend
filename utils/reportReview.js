// مراجعة تقرير الجلسة قبل نشره في غرفة الحلقة (طلب الإدارة: أخطاء التقييم والنجمات بتعمل مشاكل مع أولياء الأمور).
// عند إنهاء المعلم للجلسة يُحفظ تقرير الغرفة «في انتظار المراجعة» ويُبلَّغ المراجعون؛ المشرف/شؤون الطلاب/الإدارة يراجع وينشر.
// لو من أنهى الجلسة مراجع أصلًا يُنشر مباشرة. الإعداد يمكن إيقافه من الإدارة (النشر المباشر كما كان).
const Setting = require("../models/settingModel");
const User = require("../models/userModel");
const { hasPermission } = require("../controllers/authController");

const KEY = "session_report_review";
const DEFAULTS = Object.freeze({ enabled: true });

async function loadSettings() {
  const doc = await Setting.findOne({ key: KEY }).lean();
  return { ...DEFAULTS, ...(doc?.value || {}) };
}

async function saveSettings(value, user) {
  if (typeof value?.enabled !== "boolean") throw new Error("قيمة الإعداد غير صحيحة");
  const next = { enabled: value.enabled };
  await Setting.updateOne({ key: KEY }, { value: next, updatedBy: user._id }, { upsert: true });
  return next;
}

// المراجع: الإدارة، أو مشرف هذه الحلقة، أو من لديه صلاحية شؤون الطلاب
function canPublish(user, halaqa) {
  if (!user) return false;
  if (user.role === "admin") return true;
  if (user.role === "supervisor" && halaqa?.supervisor && String(halaqa.supervisor) === String(user._id)) return true;
  return hasPermission(user, "student_affairs");
}

// من يُبلَّغ بتقرير ينتظر المراجعة
async function reviewersFor(halaqa) {
  const users = await User.find({
    active: true,
    $or: [
      { role: "admin" },
      { role: { $in: ["teacher", "supervisor"] }, permissions: "student_affairs" },
      ...(halaqa?.supervisor ? [{ _id: halaqa.supervisor }] : []),
    ],
  }).select("_id role permissions").lean();
  return users.filter((user) => canPublish(user, halaqa));
}

module.exports = { KEY, DEFAULTS, loadSettings, saveSettings, canPublish, reviewersFor };
