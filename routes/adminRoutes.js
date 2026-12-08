const express = require("express");
const auth = require("../controllers/authController");
const admin = require("../controllers/adminController");
const subscriptions = require("../controllers/subscriptionController");
const system = require("../controllers/systemController");

const router = express.Router();

router.use(auth.protect, auth.allowTo("admin"));
router.get("/overview", admin.getOverview);
router.get("/subscriptions", subscriptions.getSubscriptions);
router.get("/system", system.getSystemStatus);
router.get("/reports", admin.getAdminReport);
router.get("/audit", admin.getAuditLog);

module.exports = router;
