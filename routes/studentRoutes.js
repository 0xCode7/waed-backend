const express = require("express");
const auth = require("../controllers/authController");
const students = require("../controllers/studentController");
const subscriptions = require("../controllers/subscriptionController");
const education = require("../controllers/educationController");
const bulk = require("../controllers/bulkController");
const studentAccount = require("../controllers/studentAccountController");
const card = require("../controllers/studentCardController");
const plan = require("../controllers/studentPlanController");
const router = express.Router();

router.use(auth.protect);
router.route("/")
  .get(auth.allowTo("admin", "teacher", "supervisor", "parent"), students.getStudents)
  .post(auth.allowTo("admin"), students.createStudent);
router.post("/bulk", auth.allowTo("admin"), bulk.bulkStudents);
router.post("/import", auth.allowTo("admin"), students.importStudents);
router.get("/:id/follow-ups", auth.allowTo("admin", "teacher", "supervisor", "parent"), students.getStudentFollowUps);
router.get("/:id/memorization-map", auth.allowTo("admin", "teacher", "supervisor", "parent"), students.getMemorizationMap);
// خطة الطالب: العرض للطاقم وولي الأمر، والتعديل للطاقم في نطاقه
router.route("/:id/plan")
  .get(auth.allowTo("admin", "teacher", "supervisor", "parent"), plan.getPlan)
  .put(auth.allowTo("admin", "teacher", "supervisor"), plan.updatePlan);
router.post("/:id/plan/tests", auth.allowTo("admin", "teacher", "supervisor"), plan.addJuzTest);
router.delete("/:id/plan/tests/:testId", auth.allowTo("admin", "teacher", "supervisor"), plan.removeJuzTest);
router.get("/:id/education", auth.allowTo("admin", "teacher", "supervisor"), education.getStudentEducation);
router.route("/:id/account")
  .get(auth.allowTo("admin"), studentAccount.getAccount)
  .post(auth.allowTo("admin"), studentAccount.issueAccount)
  .patch(auth.allowTo("admin"), studentAccount.setAccountStatus);
router.patch("/:id/progress", auth.allowTo("admin", "teacher"), students.updateProgress);
// الماليات: الإدارة أو صلاحية finance (التحقق في الـcontroller)، وولي الأمر يقرأ اشتراك ابنه فقط
router.route("/:id/subscription")
  .get(auth.allowTo("admin", "teacher", "supervisor", "parent"), subscriptions.getStudentSubscription)
  .put(auth.allowPermission("finance"), subscriptions.upsertStudentSubscription);
router.post("/:id/subscription/payments", auth.allowPermission("finance"), subscriptions.recordPayment);
router.delete("/:id/subscription/payments/:paymentId", auth.allowPermission("finance"), subscriptions.deletePayment);
// كارت الطالب: للطاقم فقط (ولي الأمر لا يرى المشاكل والشكاوى)
router.get("/:id/card", auth.allowTo("admin", "teacher", "supervisor"), card.getCard);
router.post("/:id/incidents", auth.allowTo("admin", "teacher", "supervisor"), card.addIncident);
router.route("/:id/incidents/:incidentId")
  .patch(auth.allowTo("admin", "teacher", "supervisor"), card.updateIncident)
  .delete(auth.allowTo("admin", "teacher", "supervisor"), card.deleteIncident);
router.route("/:id/photo")
  .get(auth.allowTo("admin", "teacher", "supervisor", "parent"), card.getPhoto)
  .put(auth.allowTo("admin", "parent"), express.raw({ type: () => true, limit: "4mb" }), card.uploadPhoto)
  .delete(auth.allowTo("admin", "parent"), card.deletePhoto);
router.route("/:id")
  .get(auth.allowTo("admin", "teacher", "supervisor", "parent"), students.getStudent)
  .patch(auth.allowTo("admin"), students.updateStudent);

module.exports = router;
