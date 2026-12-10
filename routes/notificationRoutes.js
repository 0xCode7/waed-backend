const express = require("express");
const auth = require("../controllers/authController");
const notifications = require("../controllers/notificationController");

const router = express.Router();

router.use(auth.protect);
router.get("/", notifications.listNotifications);
router.get("/unread-count", notifications.unreadCount);
router.get("/badge-count", notifications.badgeCount);
router.get("/preferences", notifications.getPreferences);
router.patch("/preferences", notifications.updatePreferences);
router.post("/read-all", notifications.markAllRead);
router.post("/announce", auth.allowTo("admin"), notifications.announce);
router.patch("/:id/read", notifications.markRead);

module.exports = router;
