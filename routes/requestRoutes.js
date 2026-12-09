const express = require("express");
const auth = require("../controllers/authController");
const requests = require("../controllers/requestController");

const router = express.Router();

// النطاق (ولي الأمر: طلباته / المشرف: التعليمية في حلقاته / الإدارة: الكل) يُطبق في الـcontroller
router.use(auth.protect);
router.get("/assignees", auth.allowTo("admin"), requests.listAssignees);
router.route("/")
  .get(auth.allowTo("parent", "admin", "supervisor"), requests.listRequests)
  .post(auth.allowTo("parent"), requests.createRequest);
router.route("/:id")
  .get(auth.allowTo("parent", "admin", "supervisor"), requests.getRequest)
  .patch(auth.allowTo("admin", "supervisor"), requests.updateRequest);
router.route("/:id/messages")
  .get(auth.allowTo("parent", "admin", "supervisor"), requests.getMessages)
  .post(auth.allowTo("parent", "admin", "supervisor"), requests.addMessage);
router.post("/:id/close", auth.allowTo("admin"), requests.closeRequest);
router.post("/:id/reopen", auth.allowTo("admin"), requests.reopenRequest);

module.exports = router;
