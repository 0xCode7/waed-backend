const express = require("express");
const auth = require("../controllers/authController");
const push = require("../controllers/pushController");

const router = express.Router();
// allowing password change: إلغاء الاشتراك عند الخروج يجب أن يعمل دائمًا
router.post("/unsubscribe", auth.protectAllowingPasswordChange, push.unsubscribe);
// التطبيق في الخلفية: رمز الجهاز وحده، بلا جلسة
router.get("/device/inbox", push.deviceInbox);
router.put("/device/push-token", push.linkDevice);
router.delete("/device", push.removeDevice);
router.use(auth.protect);
router.post("/device", push.registerDevice);
router.get("/config", push.config);
router.post("/subscribe", push.subscribe);
router.post("/preferences", push.preferences);

module.exports = router;
