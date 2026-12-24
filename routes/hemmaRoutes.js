const express = require("express");
const auth = require("../controllers/authController");
const hemma = require("../controllers/hemmaController");

const router = express.Router();

// يوم الهمة: الطاقم ضمن نطاق الحلقة (الكتابة يتحقق منها الـcontroller: الإدارة/معلم الحلقة/مشرفها)
router.use(auth.protect, auth.allowTo("admin", "teacher", "supervisor"));
router.route("/").get(hemma.list).post(hemma.create);
router.patch("/:id", hemma.update);
router.post("/:id/publish", hemma.publish);
router.post("/:id/cancel", hemma.cancel);

module.exports = router;
