const express = require("express");
const auth = require("../controllers/authController");
const reports = require("../controllers/reportController");
const router = express.Router();

// واجهة الجلسات القديمة (قبل /api/sessions) — باقية للتوافق. القراءة تشمل المشرف، والكتابة للإدارة والمعلم.
const staff = auth.allowTo("admin", "teacher", "supervisor");
const writers = auth.allowTo("admin", "teacher");
router.use(auth.protect);
router.route("/").get(staff, reports.getReports).post(writers, reports.createReport);
router.post("/:reportId/follow-ups", writers, reports.saveFollowUp);
router.route("/:id").get(staff, reports.getReport).patch(writers, reports.updateReport);

module.exports = router;
