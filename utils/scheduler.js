// المجدول: يعمل داخل عملية الـAPI (pm2 fork). كل مهمة بقفل في MongoDB ← لا تشغيل مزدوج حتى لو تعددت العمليات.
// يعطّل بـSCHEDULER_DISABLED=1. لا يعمل في الاختبارات (يُشغّل من server.js فقط).
const JobRun = require("../models/jobRunModel");
const { runLocked } = require("./jobs");
const reminders = require("./reminders");
const autoReminders = require("./autoReminders");
const scanner = require("./attachmentScan");
const cleanup = require("./uploadCleanup");
const initiativeMedia = require("./initiativeMedia");
const { today, addDays, weekdayOf } = require("./dates");
const automation = require("./automationEngine");
const liveJobs = require("./liveJobs");
const firstAttendees = require("./firstAttendeesPost");
const fajrCall = require("./fajrCall");

const MAX_DAILY_ATTEMPTS = 3;

async function dailyDue(name, day) {
  const runs = await JobRun.find({ name, day }).select("status").lean();
  if (runs.some((r) => r.status === "ok")) return { due: false };
  const failures = runs.filter((r) => r.status === "failed").length;
  return { due: failures < MAX_DAILY_ATTEMPTS, attempt: failures + 1 };
}

const JOBS = [
  {
    name: "scan-retry",
    everyMs: 2 * 60 * 1000,
    run: async () => runLocked("scan-retry", async () => ({ queued: await scanner.retryPending() }), { ttlMs: 5 * 60 * 1000 }),
  },
  {
    name: "homework-reminders",
    everyMs: 10 * 60 * 1000,
    run: async () => {
      const settings = await reminders.getSettings();
      const day = today();
      if (!settings.enabled || reminders.centerHour() < settings.hour) return null;
      const state = await dailyDue("homework-reminders", day);
      if (!state.due) return null;
      return runLocked("homework-reminders", () => reminders.sendDueReminders(settings), { day, attempt: state.attempt, ttlMs: 15 * 60 * 1000 });
    },
  },
  {
    name: "upload-cleanup",
    everyMs: 60 * 60 * 1000,
    run: async () => {
      // يوميًا بعد 3 فجرًا بتوقيت المركز. الحذف الفعلي فقط عند UPLOAD_CLEANUP_APPLY=true، وإلا Dry Run مسجّل.
      const day = today();
      if (reminders.centerHour() < 3) return null;
      const state = await dailyDue("upload-cleanup", day);
      if (!state.due) return null;
      const apply = process.env.UPLOAD_CLEANUP_APPLY === "true";
      return runLocked("upload-cleanup", async () => {
        const summary = await cleanup.run({ apply });
        console.log(`[cleanup] ${JSON.stringify({ ...summary, plan: undefined })}`);
        return { ...summary, plan: undefined };
      }, { day, attempt: state.attempt, ttlMs: 30 * 60 * 1000 });
    },
  },
  {
    // وسائط إثبات المبادرات: إعادة فحص ما لم يكتمل فحصه
    name: "initiative-media-rescan",
    everyMs: 15 * 60 * 1000,
    run: async () => runLocked("initiative-media-rescan", async () => ({ result: await initiativeMedia.rescanPending() }), { ttlMs: 10 * 60 * 1000 }),
  },
  {
    // حذف وسائط الإثبات بعد مدة الاحتفاظ (السجلات تبقى)
    name: "initiative-media-retention",
    everyMs: 6 * 60 * 60 * 1000,
    run: async () => runLocked("initiative-media-retention", async () => ({ result: await initiativeMedia.purgeExpiredMedia() }), { ttlMs: 30 * 60 * 1000 }),
  },
  {
    // الأتمتة: إعادة المحاولة المجدولة للتنفيذات الفاشلة (3 محاولات بحد أقصى، 20 في الدورة)
    name: "automation-retry",
    everyMs: 2 * 60 * 1000,
    run: async () => runLocked("automation-retry", () => automation.retryDue(20), { ttlMs: 10 * 60 * 1000 }),
  },
  {
    // الأتمتة: أحداث الجدولة (السبت = أسبوعي للأسبوع المنقضي، أول الشهر = شهري للشهر المنقضي) + المبادرات المنتهية بالتاريخ.
    // مرة يوميًا بعد السادسة صباحًا بتوقيت المركز؛ معرف الحدث ثابت فلا يتكرر التنفيذ.
    name: "automation-schedule",
    everyMs: 30 * 60 * 1000,
    run: async () => {
      const day = today();
      if (reminders.centerHour() < 6) return null;
      const state = await dailyDue("automation-schedule", day);
      if (!state.due) return null;
      return runLocked("automation-schedule", async () => scheduleEvents(day), { day, attempt: state.attempt, ttlMs: 30 * 60 * 1000 });
    },
  },
  // WAED Live: معالجة صندوق أحداث الوسائط المتبقي + المصالحة + التنظيف (تحت نفس قفل الأحداث)
  {
    // «أول الحاضرين»: بطاقة لغرفة الحلقة بعد 10 دقائق من موعدها
    name: "first-attendees",
    everyMs: 60 * 1000,
    run: async () => runLocked("first-attendees", () => firstAttendees.run({ post: require("../controllers/chatController").postToHalaqaRoom }), { ttlMs: 5 * 60 * 1000 }),
  },
  {
    // «نداء الفجر»: بطاقة لغرف الحلقات المشاركة + إشعار لأولياء الأمور بعد الأذان بدقائق
    name: "fajr-call",
    everyMs: 60 * 1000,
    run: async () => runLocked("fajr-call", () => fajrCall.run({ post: require("../controllers/chatController").postToHalaqaRoom }), { ttlMs: 5 * 60 * 1000 }),
  },
  {
    // تذكير المعلم بتسجيل الجلسة بعد موعد الحلقة + تنبيه المشرف تاني يوم (utils/autoReminders)
    name: "session-reminders",
    everyMs: 10 * 60 * 1000,
    run: async () => {
      const settings = await autoReminders.getSettings("session");
      if (!settings.enabled) return null;
      return runLocked("session-reminders", () => autoReminders.runSessionReminders(settings), { ttlMs: 8 * 60 * 1000 });
    },
  },
  {
    // تذكير الاشتراك المتأخر لأولياء الأمور: مرة يوميًا بعد الساعة المحددة (مقفول افتراضيًا)
    name: "fee-reminders",
    everyMs: 30 * 60 * 1000,
    run: async () => {
      const settings = await autoReminders.getSettings("fees");
      const day = today();
      if (!settings.enabled || reminders.centerHour() < settings.hour) return null;
      const state = await dailyDue("fee-reminders", day);
      if (!state.due) return null;
      return runLocked("fee-reminders", () => autoReminders.runFeeReminders(settings), { day, attempt: state.attempt, ttlMs: 20 * 60 * 1000 });
    },
  },
  {
    // فرسان/نجمات الشهر الماضي: ترشيحات «مسودة» يوم 1 من الشهر تنتظر اعتماد شؤون الطلاب
    name: "monthly-knights",
    everyMs: 30 * 60 * 1000,
    run: async () => runLocked("monthly-knights", () => require("./monthlyKnights").runMonthly(), { ttlMs: 20 * 60 * 1000 }),
  },
  {
    name: "live-events",
    everyMs: 60 * 1000,
    run: async () => (liveJobs.enabled() ? runLocked("live-events", () => liveJobs.housekeeping(), { ttlMs: 5 * 60 * 1000 }) : null),
  },
  {
    // الحلقات الأونلاين: تجهيز مواعيد اليوم وبكرة تلقائيًا (قبل التذكيرات)
    name: "live-online-halaqas",
    everyMs: 5 * 60 * 1000,
    run: async () => (liveJobs.enabled() ? runLocked("live-online-halaqas", () => require("./onlineHalaqas").sync(), { ttlMs: 5 * 60 * 1000 }) : null),
  },
  {
    name: "live-usage-alert",
    everyMs: 30 * 60 * 1000,
    run: async () => (liveJobs.enabled() ? runLocked("live-usage-alert", () => require("./liveUsage").alertAdmins(), { ttlMs: 5 * 60 * 1000 }) : null),
  },
  {
    name: "live-reminders",
    everyMs: 2 * 60 * 1000,
    run: async () => (liveJobs.enabled() ? runLocked("live-reminders", () => liveJobs.reminders(), { ttlMs: 5 * 60 * 1000 }) : null),
  },
];

async function scheduleEvents(day) {
  const emitted = [];
  if (weekdayOf(day) === 6) {
    const period = { from: addDays(day, -7), to: addDays(day, -1) };
    await automation.handle("schedule.weekly", { period });
    emitted.push("weekly");
  }
  if (day.endsWith("-01")) {
    const lastDay = addDays(day, -1);
    const period = { from: `${lastDay.slice(0, 8)}01`, to: lastDay };
    await automation.handle("schedule.monthly", { period });
    emitted.push("monthly");
  }
  const { Initiative } = require("../models/initiativeModel");
  const ended = await Initiative.find({ status: "active", endDay: { $lt: day } }).select("_id").limit(50).lean();
  for (const i of ended) await automation.handle("initiative.ended", { initiative: i._id });
  return { emitted, endedInitiatives: ended.length };
}

let timers = [];
function start() {
  if (process.env.SCHEDULER_DISABLED === "1") { console.log("[scheduler] disabled"); return; }
  const last = new Map();
  const tick = async () => {
    for (const job of JOBS) {
      if (Date.now() - (last.get(job.name) || 0) < job.everyMs) continue;
      last.set(job.name, Date.now());
      try { await job.run(); } catch (error) { console.error(`[scheduler] ${job.name}: ${error.message}`); }
    }
  };
  timers.push(setTimeout(tick, 15 * 1000));
  timers.push(setInterval(tick, 60 * 1000));
  console.log("[scheduler] started");
}
const stop = () => { timers.forEach(clearInterval); timers = []; };

module.exports = { start, stop, JOBS, dailyDue, scheduleEvents };
