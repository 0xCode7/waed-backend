const express = require("express");
const auth = require("../controllers/authController");
const sessions = require("../controllers/sessionController");

const router = express.Router();

router.use(auth.protect, auth.allowTo("admin", "teacher"));
router.patch("/:id", sessions.checkHomework);

module.exports = router;
