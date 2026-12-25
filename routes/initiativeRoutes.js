const express = require("express");
const auth = require("../controllers/authController");
const initiatives = require("../controllers/initiativeController");
const guests = require("../controllers/publicInitiativeController");

const router = express.Router();
const manage = auth.allowPermission("student_affairs");

// العرض حسب الدور داخل الـcontroller (المدير/المعلم والمشرف لحلقاتهم/الطالب وولي الأمر المؤهلون)
router.use(auth.protect);
router.route("/").get(initiatives.list).post(manage, initiatives.create);
router.get("/presets", manage, initiatives.presets);
router.route("/:id").get(initiatives.get).patch(manage, initiatives.update);
router.post("/:id/consent", auth.allowTo("parent"), initiatives.setConsent);
router.post("/:id/attempts", auth.allowTo("student", "parent"), initiatives.startAttempt);
router.post("/:id/attempts/:attemptId/media", auth.allowTo("student", "parent"),
  express.raw({ type: () => true, limit: "7mb" }), initiatives.uploadMedia);
router.post("/:id/entries", auth.allowTo("student", "parent"), initiatives.submitEntry);
router.get("/:id/entries", manage, initiatives.listEntries);
router.patch("/:id/entries/:entryId", manage, initiatives.reviewEntry);
router.get("/:id/me", auth.allowTo("student", "parent"), initiatives.mine);
router.get("/:id/leaderboard", initiatives.leaderboard);
router.post("/:id/board", manage, initiatives.postBoard);
router.post("/:id/awards", manage, initiatives.draftAwards);
router.get("/:id/guests", manage, guests.list);
router.delete("/:id/guests/:guestId", manage, guests.remove);
router.get("/:id/media/:mediaId", manage, initiatives.getMedia);

module.exports = router;
