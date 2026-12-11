const express = require("express");
const auth = require("../controllers/authController");
const quran = require("../controllers/quranController");

const router = express.Router();

// المصحف متاح لكل الأدوار؛ نص المصحف ملفات ثابتة في الواجهة، والخادم يحفظ موضع القراءة فقط
router.use(auth.protect);
router.route("/position").get(quran.getPosition).put(quran.savePosition);

module.exports = router;
