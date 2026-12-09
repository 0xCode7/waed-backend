const express = require("express");
const auth = require("../controllers/authController");
const parent = require("../controllers/parentController");
const family = require("../controllers/familyController");
const programs = require("../controllers/programController");

const Enrollment = require("../models/enrollmentModel");
const { syncProgramRoomsSafe } = require("../controllers/chatController");

const router = express.Router();

// رد/إلغاء ولي الأمر على تسجيل: تحديث غرف مجموعات البرنامج بعد النجاح
const syncEnrollmentRooms = (req, res, next) => {
  res.on("finish", async () => {
    if (res.statusCode >= 400) return;
    const enrollment = await Enrollment.findById(req.params.id).select("program").lean().catch(() => null);
    if (enrollment?.program) syncProgramRoomsSafe(enrollment.program);
  });
  next();
};

// كل المسارات لولي الأمر فقط، وكل مسار لابن يتحقق من ملكيته في الـcontroller
router.use(auth.protect, auth.allowTo("parent"));
router.get("/dashboard", parent.getDashboard);
router.get("/children/:id/attendance", family.getAttendance);
router.get("/children/:id/homework", family.getHomework);
router.get("/children/:id/report", family.getReport);
router.get("/children/:id/progress", family.getProgress);
router.post("/homework/:id/done", family.markHomeworkDone);
router.get("/programs", programs.parentPrograms);
router.post("/programs/:id/requests", programs.parentRequest);
router.patch("/enrollments/:id", syncEnrollmentRooms, programs.parentReply);
router.post("/enrollments/:id/cancel", syncEnrollmentRooms, programs.parentCancel);

module.exports = router;
