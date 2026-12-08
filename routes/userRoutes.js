const express = require("express");
const auth = require("../controllers/authController");
const users = require("../controllers/userController");
const router = express.Router();

router.use(auth.protect, auth.allowTo("admin"));
router.route("/").get(users.getAllUsers).post(users.createUser);
router.patch("/:id/reset-password", users.resetPassword);
router.post("/:id/transfer-halaqas", users.transferHalaqas);
router.put("/:id/halaqas", users.setSupervisedHalaqas);
router.route("/:id").get(users.getUser).patch(users.updateUser);

module.exports = router;
