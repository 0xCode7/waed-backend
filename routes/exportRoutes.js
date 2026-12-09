const express = require("express");
const auth = require("../controllers/authController");
const exportsController = require("../controllers/exportController");

const router = express.Router();
router.use(auth.protect);
router.get("/students/:id/report", exportsController.studentReport);

module.exports = router;
