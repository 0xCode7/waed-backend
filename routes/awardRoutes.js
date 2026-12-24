const express = require("express");
const auth = require("../controllers/authController");
const awards = require("../controllers/awardController");

const router = express.Router();

// التكريم: الإدارة أو صلاحية شؤون الطلاب. ولي الأمر والطالب: المنشور الخاص بهم فقط (/mine).
router.use(auth.protect);
router.get("/mine", auth.allowTo("parent", "student"), awards.myAwards);

router.use(auth.allowPermission("student_affairs"));
router.route("/criteria").get(awards.getCriteria).put(awards.updateCriteria);
router.route("/template-settings").get(awards.getTemplateSettings).put(awards.updateTemplateSettings);
router.get("/halaqas", awards.listHalaqas);
router.get("/students", awards.searchStudents);
router.post("/nominations", awards.nominations);
router.post("/monthly", awards.generateMonthly);
router.get("/month-overview", awards.monthOverview);
router.route("/").get(awards.listAwards).post(awards.createAward);
router.patch("/:id", awards.updateAward);
router.post("/:id/approve", awards.approveAward);
router.post("/:id/publish", awards.publishAward);
router.post("/:id/cancel", awards.cancelAward);

module.exports = router;
