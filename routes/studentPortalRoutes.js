const express = require("express");
const auth = require("../controllers/authController");
const family = require("../controllers/familyController");
const programs = require("../controllers/programController");

const router = express.Router();

// حساب الطالب: ملفه فقط (يُحدد من الحساب نفسه، لا من معرّف في الطلب)
router.use(auth.protect, auth.allowTo("student"));
router.get("/home", family.getStudentHome);
router.get("/homework", family.getHomework);
router.get("/progress", family.getProgress);
router.get("/attendance", family.getAttendance);
router.post("/homework/:id/done", family.markHomeworkDone);
router.get("/programs", programs.studentPrograms);

module.exports = router;
