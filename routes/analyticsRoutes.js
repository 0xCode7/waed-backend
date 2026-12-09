const express = require("express");
const auth = require("../controllers/authController");
const education = require("../controllers/educationController");

const router = express.Router();

// التقارير التعليمية: الإدارة والمعلم والمشرف (كلٌّ حسب نطاقه). ولي الأمر يرى ملخصه من بوابته.
router.use(auth.protect, auth.allowTo("admin", "teacher", "supervisor"));
router.get("/halaqas/:id", education.halaqaAnalytics);
router.get("/students/:id", education.studentAnalytics);

module.exports = router;
