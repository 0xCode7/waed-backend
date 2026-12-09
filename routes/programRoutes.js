const express = require("express");
const auth = require("../controllers/authController");
const programs = require("../controllers/programController");

const router = express.Router();

// القراءة: الإدارة + المعلم/المشرف ضمن نطاقهم. الإدارة فقط: الإنشاء والتعديل والتسجيل والمجموعات.
router.use(auth.protect, auth.allowTo("admin", "teacher", "supervisor"));
router.route("/types").get(programs.listTypes).post(auth.allowTo("admin"), programs.createType);
router.patch("/types/:id", auth.allowTo("admin"), programs.updateType);
router.get("/overview", auth.allowTo("admin"), programs.getOverview);
router.get("/report", programs.getReport);
router.route("/").get(programs.listPrograms).post(auth.allowTo("admin"), programs.createProgram);
router.route("/:id").get(programs.getProgram).patch(auth.allowTo("admin"), programs.updateProgram);
router.patch("/:id/plan/units/:unitId", auth.allowTo("admin", "teacher"), programs.markUnit);
router.post("/:id/groups", auth.allowTo("admin"), programs.createGroup);
router.patch("/:id/groups/:groupId", auth.allowTo("admin"), programs.updateGroup);
router.post("/:id/enrollments", auth.allowTo("admin"), programs.addEnrollments);
router.post("/:id/enrollments/bulk", auth.allowTo("admin"), programs.bulkEnrollments);

module.exports = router;
