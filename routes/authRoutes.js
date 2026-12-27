const express = require("express");
const authController = require("../controllers/authController");
const preferenceController = require("../controllers/preferenceController");
const { limitRefresh } = require("../utils/rateLimiter");
const router = express.Router();

const { protectAllowingPasswordChange } = authController;

router.post("/login", authController.login);
router.post("/reset-password", authController.resetPassword);
router.post("/reset-password/check", authController.checkResetCode);
router.post("/refresh-token", limitRefresh, authController.refreshToken);
// المسارات دي متاحة حتى لو كلمة المرور المؤقتة لسه ما اتغيرتش
router.get("/me", protectAllowingPasswordChange, authController.me);
router.patch("/me", authController.protect, authController.updateMe);
router.put("/me/nav-order", authController.protect, authController.updateNavOrder);
router.get("/me/preferences", authController.protect, preferenceController.getMine);
router.put("/me/preferences", authController.protect, preferenceController.saveMine);
router.patch("/change-password", protectAllowingPasswordChange, authController.changePassword);
router.post("/logout", protectAllowingPasswordChange, authController.logout);

module.exports = router;
