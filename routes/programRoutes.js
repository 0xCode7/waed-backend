const express = require("express");
const auth = require("../controllers/authController");
const programs = require("../controllers/programController");

const { syncProgramRoomsSafe } = require("../controllers/chatController");

const router = express.Router();

// بعد نجاح أي تعديل على البرنامج/المجموعات/التسجيل: تحديث عضوية غرف مجموعات البرنامج
const syncRooms = (req, res, next) => {
  res.on("finish", () => { if (res.statusCode < 400 && req.params.id) syncProgramRoomsSafe(req.params.id); });
  next();
};

// القراءة: الإدارة + المعلم/المشرف ضمن نطاقهم. الإدارة فقط: الإنشاء والتعديل والتسجيل والمجموعات.
router.use(auth.protect, auth.allowTo("admin", "teacher", "supervisor"));
router.route("/types").get(programs.listTypes).post(auth.allowTo("admin"), programs.createType);
router.patch("/types/:id", auth.allowTo("admin"), programs.updateType);
router.get("/overview", auth.allowTo("admin"), programs.getOverview);
router.get("/report", programs.getReport);
router.get("/my-training", auth.allowTo("teacher", "supervisor"), programs.myTraining);
router.route("/").get(programs.listPrograms).post(auth.allowTo("admin"), programs.createProgram);
router.route("/:id").get(programs.getProgram).patch(auth.allowTo("admin"), syncRooms, programs.updateProgram);
router.patch("/:id/plan/units/:unitId", auth.allowTo("admin", "teacher"), programs.markUnit);
router.post("/:id/groups", auth.allowTo("admin"), syncRooms, programs.createGroup);
router.patch("/:id/groups/:groupId", auth.allowTo("admin"), syncRooms, programs.updateGroup);
router.post("/:id/enrollments", auth.allowTo("admin"), syncRooms, programs.addEnrollments);
router.post("/:id/participants", auth.allowTo("admin"), programs.addParticipants);
router.patch("/:id/participants/:memberId", auth.allowTo("admin"), programs.updateParticipant);
router.post("/:id/enrollments/bulk", auth.allowTo("admin"), syncRooms, programs.bulkEnrollments);

module.exports = router;
