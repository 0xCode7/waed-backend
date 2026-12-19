const express = require("express");
const auth = require("../controllers/authController");
const sessions = require("../controllers/sessionController");

const router = express.Router();

// القراءة: الإدارة والمعلم والمشرف (حسب النطاق). الكتابة: الإدارة ومعلم الحلقة فقط.
router.use(auth.protect);
router.route("/")
  .get(auth.allowTo("admin", "teacher", "supervisor"), sessions.listSessions)
  .post(auth.allowTo("admin", "teacher"), sessions.openSession);
router.route("/:id")
  .get(auth.allowTo("admin", "teacher", "supervisor"), sessions.getSession)
  .patch(auth.allowTo("admin", "teacher"), sessions.updateSession);
router.put("/:id/attendance", auth.allowTo("admin", "teacher"), sessions.saveAttendance);
router.post("/:id/arrivals", auth.allowTo("admin", "teacher"), sessions.recordArrival);
router.put("/:id/students/:studentId", auth.allowTo("admin", "teacher"), sessions.saveStudentRecord);
router.post("/:id/homework", auth.allowTo("admin", "teacher"), sessions.assignBulkHomework);

module.exports = router;
