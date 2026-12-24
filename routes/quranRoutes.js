const express = require("express");
const auth = require("../controllers/authController");
const quran = require("../controllers/quranController");

const router = express.Router();

// أصول المصحف عامة وموقعة بالبصمة؛ موضع القراءة خاص بالمستخدم.
router.get("/mushaf", quran.getMushafManifest);
router.get("/mushaf/pages/:page/:extension", quran.getMushafPage);
router.get("/mushaf/riwayat/:riwayah/:page/:extension", quran.getMushafPage);
router.use(auth.protect);
router.route("/position").get(quran.getPosition).put(quran.savePosition);

module.exports = router;
