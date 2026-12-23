const express = require("express");
const auth = require("../controllers/authController");
const reports = require("../controllers/reportController");
const router = express.Router();

// واجهة الجلسات القديمة (قبل /api/sessions) — باقية للتوافق. القراءة تشمل المشرف، والكتابة للإدارة والمعلم.
const staff = auth.allowTo("admin", "teacher", "supervisor");
const creators = auth.allowTo("admin", "teacher");
const ownerOnly = auth.allowTo("teacher");
router.use(auth.protect);
router.route("/scoring").get(staff, reports.getScoring).put(auth.allowTo("admin"), reports.updateScoring);
router.route("/").get(staff, reports.getReports).post(creators, reports.createReport);
router.post("/:reportId/follow-ups", ownerOnly, reports.saveFollowUp);
router.post("/:id/review-notes", auth.allowTo("admin", "supervisor"), reports.addReviewNote);
router.post("/:id/resolve-correction", ownerOnly, reports.resolveCorrection);
router.route("/:id").get(staff, reports.getReport).patch(ownerOnly, reports.updateReport);

module.exports = router;
