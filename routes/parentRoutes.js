const express = require("express");
const auth = require("../controllers/authController");
const parent = require("../controllers/parentController");
const family = require("../controllers/familyController");

const router = express.Router();

// كل المسارات لولي الأمر فقط، وكل مسار لابن يتحقق من ملكيته في الـcontroller
router.use(auth.protect, auth.allowTo("parent"));
router.get("/dashboard", parent.getDashboard);
router.get("/children/:id/attendance", family.getAttendance);
router.get("/children/:id/homework", family.getHomework);
router.get("/children/:id/report", family.getReport);
router.get("/children/:id/progress", family.getProgress);
router.post("/homework/:id/done", family.markHomeworkDone);

module.exports = router;
