// رسايل الغياب لولي الأمر (متدرجة حسب تكرار الغياب) + ملخص للإدارة ومشرف الحلقة.
// المستويات: مرة واحدة ← مرتين ورا بعض ← غياب متكرر (3 مرات أو أكتر في أسبوع أو في الشهر).
// «غايب بعذر» مش بيتحسب غياب ومش بيقطع العدّ.
const { addDays } = require("./dates");

const CONSECUTIVE = 2;
const FREQUENT = 3;

const num = (n) => Number(n).toLocaleString("ar-EG");
const times = (n) => (n === 2 ? "حلقتين" : `${num(n)} حلقات`);
const dayText = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString("ar-EG", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

// history: [{ day, attendance }] لجلسات مكتملة للطالب، فيها جلسة النهارده. day = يوم الجلسة الحالية
function absenceLevel(history, day) {
  const list = history.filter((item) => item.day && item.day <= day).sort((a, b) => (a.day < b.day ? 1 : -1));
  let streak = 0;
  for (const item of list) {
    if (item.attendance === "excused") continue;
    if (item.attendance !== "absent") break;
    streak += 1;
  }
  const absences = list.filter((item) => item.attendance === "absent");
  const weekFrom = addDays(day, -6);
  const week = absences.filter((item) => item.day >= weekFrom).length;
  const month = absences.filter((item) => item.day.slice(0, 7) === day.slice(0, 7)).length;
  const level = week >= FREQUENT || month >= FREQUENT ? "frequent" : streak >= CONSECUTIVE ? "consecutive" : "once";
  return { level, streak, week, month };
}

// نص الرسالة لولي الأمر: name = الاسم الأول، girl = بنت
function parentMessage({ level, streak, week, month }, { name, girl, day }) {
  const child = girl ? "ابنتكم" : "ابنكم";
  const well = girl ? "تكون بخير" : "يكون بخير";
  const wait = girl ? "ننتظرها" : "ننتظره";
  if (level === "frequent") {
    const when = week >= FREQUENT ? `${num(week)} مرات خلال الأسبوع ده` : `${num(month)} مرات الشهر ده`;
    return {
      title: `نطمئن على ${name}: الغياب اتكرر ${when}`,
      body: `السلام عليكم، لاحظنا إن ${child} ${name} غاب${girl ? "ت" : ""} عن الحلقة ${when}. نتمنى تكونوا كلكم بخير. انتظام الحضور بيفرق جدًا في ثبات الحفظ، ويسعدنا نتواصل معاكم علشان نطمن ونساعد${girl ? "ها" : "ه"}. تقدروا تراسلوا المعلم من المنصة في أي وقت.`,
    };
  }
  if (level === "consecutive") {
    return {
      title: `افتقدنا ${name} ${times(streak)} ورا بعض`,
      body: `السلام عليكم، ${child} ${name} غاب${girl ? "ت" : ""} عن آخر ${times(streak)} ورا بعض، وإحنا حابين نطمن ${girl ? "عليها" : "عليه"}. نتمنى ${well}. لو فيه ظرف أو عذر، يا ريت تبلغونا علشان نساعد${girl ? "ها" : "ه"} ${girl ? "تلحق" : "يلحق"} اللي فاته، و${wait} في الحلقة الجاية بإذن الله.`,
    };
  }
  return {
    title: `افتقدنا ${name} في حلقة النهارده`,
    body: `السلام عليكم، ${child} ${name} ماحضر${girl ? "تش" : "ش"} حلقة يوم ${dayText(day)}. نتمنى ${well}، و${wait} في الحلقة الجاية بإذن الله. لو فيه عذر تقدروا تبلغوا المعلم من المنصة.`,
  };
}

// ملخص الإدارة لجلسة واحدة: rows = [{ name, level, streak, week, month }]
function adminSummary(rows, { halaqa, day }) {
  const consecutive = rows.filter((row) => row.level === "consecutive");
  const frequent = rows.filter((row) => row.level === "frequent");
  const parts = [`غاب ${num(rows.length)} طالب بدون عذر.`];
  if (consecutive.length) parts.push(`غياب متتالي: ${consecutive.map((row) => `${row.name} (${times(row.streak)})`).join("، ")}.`);
  if (frequent.length) parts.push(`غياب متكرر: ${frequent.map((row) => `${row.name} (${num(Math.max(row.week, row.month))} مرات)`).join("، ")}.`);
  parts.push("اتبعت لأولياء الأمور رسالة اطمئنان.");
  const flagged = consecutive.length + frequent.length;
  return {
    title: `${flagged ? "⚠️ " : ""}غياب في حلقة ${halaqa} — ${dayText(day)}`,
    body: parts.join(" "),
  };
}

// تاريخ الحضور في الجلسات المكتملة لآخر 40 يوم، لطلاب معينين: Map(studentId → [{ day, attendance }])
async function historyFor(studentIds, day) {
  const FollowUp = require("../models/studentFollowUpModel");
  const HalaqaReport = require("../models/halaqaReportModel");
  const { sessionDay } = require("./education");
  const from = addDays(day, -40);
  const records = await FollowUp.find({ student: { $in: studentIds }, createdAt: { $gte: new Date(`${from}T00:00:00Z`) } })
    .select("report student attendance").lean();
  const sessions = await HalaqaReport.find({ _id: { $in: [...new Set(records.map((r) => String(r.report)))] }, status: { $ne: "open" } })
    .select("day date").lean();
  const dayOf = new Map(sessions.map((s) => [String(s._id), sessionDay(s)]));
  const map = new Map(studentIds.map((id) => [String(id), []]));
  for (const record of records) {
    const d = dayOf.get(String(record.report));
    if (d && d >= from) map.get(String(record.student))?.push({ day: d, attendance: record.attendance });
  }
  return map;
}

module.exports = { CONSECUTIVE, FREQUENT, absenceLevel, parentMessage, adminSummary, historyFor };
