const express = require("express");
const auth = require("../controllers/authController");
const admin = require("../controllers/adminController");
const subscriptions = require("../controllers/subscriptionController");

const router = express.Router();

router.use(auth.protect, auth.allowTo("admin"));
router.get("/overview", admin.getOverview);
router.get("/subscriptions", subscriptions.getSubscriptions);

module.exports = router;
