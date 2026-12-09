const express = require("express");
const auth = require("../controllers/authController");
const students = require("../controllers/studentController");
const subscriptions = require("../controllers/subscriptionController");
const education = require("../controllers/educationController");
const bulk = require("../controllers/bulkController");
const studentAccount = require("../controllers/studentAccountController");
const router = express.Router();

router.use(auth.protect);
router.route("/")
  .get(auth.allowTo("admin", "teacher", "supervisor", "parent"), students.getStudents)
  .post(auth.allowTo("admin"), students.createStudent);
router.post("/bulk", auth.allowTo("admin"), bulk.bulkStudents);
router.get("/:id/follow-ups", auth.allowTo("admin", "teacher", "supervisor", "parent"), students.getStudentFollowUps);
router.get("/:id/education", auth.allowTo("admin", "teacher", "supervisor"), education.getStudentEducation);
router.route("/:id/account")
  .get(auth.allowTo("admin"), studentAccount.getAccount)
  .post(auth.allowTo("admin"), studentAccount.issueAccount)
  .patch(auth.allowTo("admin"), studentAccount.setAccountStatus);
router.patch("/:id/progress", auth.allowTo("admin", "teacher"), students.updateProgress);
router.route("/:id/subscription")
  .get(auth.allowTo("admin", "parent"), subscriptions.getStudentSubscription)
  .put(auth.allowTo("admin"), subscriptions.upsertStudentSubscription);
router.post("/:id/subscription/payments", auth.allowTo("admin"), subscriptions.recordPayment);
router.delete("/:id/subscription/payments/:paymentId", auth.allowTo("admin"), subscriptions.deletePayment);
router.route("/:id")
  .get(auth.allowTo("admin", "teacher", "supervisor", "parent"), students.getStudent)
  .patch(auth.allowTo("admin"), students.updateStudent);

module.exports = router;
