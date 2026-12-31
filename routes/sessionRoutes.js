const express = require("express");
const auth = require("../controllers/authController");
const sessions = require("../controllers/sessionController");

const router = express.Router();

// القراءة: الإدارة والمعلم والمشرف (حسب النطاق). الكتابة: الإدارة ومعلم الحلقة فقط.
router.use(auth.protect);
router.route("/")
  .get(auth.allowTo("admin", "teacher", "supervisor"), sessions.listSessions)
  .post(auth.allowTo("admin", "teacher"), sessions.openSession);
// مراجعة تقارير الغرف قبل النشر (قبل /:id)
router.get("/report-review", auth.allowTo("admin", "teacher", "supervisor"), sessions.reportReviewQueue);
router.put("/report-review/settings", auth.allowTo("admin"), sessions.updateReportReviewSettings);
router.route("/:id")
  .get(auth.allowTo("admin", "teacher", "supervisor"), sessions.getSession)
  .patch(auth.allowTo("admin", "teacher"), sessions.updateSession);
router.put("/:id/attendance", auth.allowTo("admin", "teacher"), sessions.saveAttendance);
router.post("/:id/arrivals", auth.allowTo("admin", "teacher"), sessions.recordArrival);
router.put("/:id/students/:studentId", auth.allowTo("admin", "teacher"), sessions.saveStudentRecord);
router.put("/:id/knight", auth.allowTo("admin", "teacher", "supervisor"), sessions.decideKnight);
router.post("/:id/first-attendees", auth.allowTo("admin", "teacher", "supervisor"), sessions.sendFirstAttendees);
router.post("/:id/publish-report", auth.allowTo("admin", "teacher", "supervisor"), sessions.publishRoomReport);
router.post("/:id/homework", auth.allowTo("admin", "teacher"), sessions.assignBulkHomework);

module.exports = router;
