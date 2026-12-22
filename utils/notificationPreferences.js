const NotificationPreference = require("../models/notificationPreferenceModel");

const DEFAULTS = Object.freeze({
  directMessages: true, halaqaMessages: true, programMessages: true,
  homework: true, requests: true, complaints: true, announcements: true,
  quietHours: { enabled: false, start: "22:00", end: "07:00" },
});
const KEYS = ["directMessages", "halaqaMessages", "programMessages", "homework", "requests", "complaints", "announcements"];
const REQUEST_TYPES = new Set(["request_new", "request_reply", "request_parent_reply", "request_status"]);

const view = (doc) => ({
  ...Object.fromEntries(KEYS.map((key) => [key, doc?.[key] ?? DEFAULTS[key]])),
  quietHours: { ...DEFAULTS.quietHours, ...(doc?.quietHours || {}) },
});

function categoryFor(entry) {
  if (entry.type === "message") return entry.push?.category || "directMessages";
  if (["homework", "homework_due", "listening"].includes(entry.type)) return "homework";
  if (REQUEST_TYPES.has(entry.type)) return entry.push?.complaint ? "complaints" : "requests";
  if (entry.type === "announcement") return "announcements";
  return null;
}

function inQuietHours(preferences, date = new Date()) {
  const quiet = preferences.quietHours;
  if (!quiet?.enabled || quiet.start === quiet.end) return false;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(date);
  const now = Number(parts.find((p) => p.type === "hour").value) * 60 + Number(parts.find((p) => p.type === "minute").value);
  const minutes = (value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  const start = minutes(quiet.start); const end = minutes(quiet.end);
  return start < end ? now >= start && now < end : now >= start || now < end;
}

const allows = (preferences, entry, date) => {
  const category = categoryFor(entry);
  return (!category || preferences[category] !== false) && !inQuietHours(preferences, date);
};

async function forUsers(ids) {
  const docs = await NotificationPreference.find({ user: { $in: ids } }).lean();
  const found = new Map(docs.map((doc) => [String(doc.user), view(doc)]));
  return new Map(ids.map((id) => [String(id), found.get(String(id)) || view()]));
}

module.exports = { DEFAULTS, KEYS, view, categoryFor, inQuietHours, allows, forUsers };
