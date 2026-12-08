const express = require("express");
const auth = require("../controllers/authController");
const education = require("../controllers/educationController");

const router = express.Router();

router.use(auth.protect, auth.allowTo("teacher", "supervisor"));
router.get("/overview", education.getOverview);

module.exports = router;
