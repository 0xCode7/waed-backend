// إيقاظ تطبيق أندرويد عند إشعار جديد عبر Firebase Cloud Messaging (اختياري: FCM_SERVICE_ACCOUNT_B64).
// الرسالة نفسها فارغة: "يوجد جديد" فقط. التطبيق يقرأ الإشعار من خادمنا (utils/deviceInbox)، فلا يمر اسم ولا نص عبر Google.
const jwt = require("jsonwebtoken");
const DeviceToken = require("../models/deviceTokenModel");
const preferences = require("./notificationPreferences");

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TIMEOUT_MS = 10000;

// يرجع بيانات الحساب أو null لو غير مضبوط/غير صحيح
function parse(value) {
  try {
    const { project_id: project, client_email: email, private_key: key } = JSON.parse(Buffer.from(String(value || ""), "base64").toString("utf8"));
    return /^[a-z0-9-]+$/.test(project) && /^[^@\s]+@[^@\s]+$/.test(email) && key.includes("PRIVATE KEY") ? { project, email, key } : null;
  } catch {
    return null;
  }
}
const account = () => parse(process.env.FCM_SERVICE_ACCOUNT_B64);
const configured = () => Boolean(account());

let access = { email: null, token: null, until: 0 };
let pending = null;
async function accessToken(sa) {
  if (access.email === sa.email && access.until > Date.now()) return access.token;
  pending ||= (async () => {
    const assertion = jwt.sign({ scope: SCOPE }, sa.key, { algorithm: "RS256", issuer: sa.email, audience: TOKEN_URL, expiresIn: "1h" });
    const response = await fetch(TOKEN_URL, {
      method: "POST", signal: AbortSignal.timeout(TIMEOUT_MS),
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    });
    if (!response.ok) throw new Error(`token ${response.status}`);
    const { access_token: token, expires_in: seconds } = await response.json();
    access = { email: sa.email, token, until: Date.now() + (seconds - 300) * 1000 };
    return token;
  })().finally(() => { pending = null; });
  return pending;
}

// نفس الإشعارات الجديدة التي تذهب إلى Web Push. لا يرمي أخطاء.
async function wake(entries) {
  const sa = account();
  if (!sa || !entries.length) return { sent: 0, removed: 0 };
  const result = { sent: 0, removed: 0 };
  try {
    const users = [...new Set(entries.map((entry) => String(entry.user)))];
    const [devices, prefs] = await Promise.all([
      DeviceToken.find({ user: { $in: users }, pushToken: { $type: "string" } }).select("user pushToken").lean(),
      preferences.forUsers(users),
    ]);
    // لا نوقظ الهاتف لإشعار أوقفه صاحبه أو في وقت الهدوء
    const wanted = devices.filter((d) => entries.some((e) => String(e.user) === String(d.user) && preferences.allows(prefs.get(String(d.user)), e)));
    if (!wanted.length) return result;
    const token = await accessToken(sa);
    await Promise.all(wanted.map(async (device) => {
      try {
        const response = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project}/messages:send`, {
          method: "POST", signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ message: { token: device.pushToken, data: { type: "inbox" }, android: { priority: "HIGH", ttl: "86400s", collapse_key: "inbox" } } }),
        });
        if (response.ok) { result.sent += 1; return; }
        const { error } = await response.json().catch(() => ({}));
        const code = error?.details?.find((x) => x.errorCode)?.errorCode;
        // التطبيق أُزيل أو الرمز لمشروع آخر
        if (code === "UNREGISTERED" || code === "SENDER_ID_MISMATCH") {
          await DeviceToken.updateOne({ _id: device._id, pushToken: device.pushToken }, { $unset: { pushToken: 1 } });
          result.removed += 1;
        } else {
          if (response.status === 401) access.until = 0;
          console.error(`[fcm] send failed: ${response.status} ${code || ""}`);
        }
      } catch (error) {
        console.error("[fcm] send failed:", error.name);
      }
    }));
  } catch (error) {
    console.error("[fcm] failed:", error.message);
  }
  return result;
}

module.exports = { parse, configured, wake };
