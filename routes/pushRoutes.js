const express = require("express");
const auth = require("../controllers/authController");
const push = require("../controllers/pushController");

const router = express.Router();
// allowing password change: إلغاء الاشتراك عند الخروج يجب أن يعمل دائمًا
router.post("/unsubscribe", auth.protectAllowingPasswordChange, push.unsubscribe);
router.use(auth.protect);
router.get("/config", push.config);
router.post("/subscribe", push.subscribe);
router.post("/preferences", push.preferences);

module.exports = router;
