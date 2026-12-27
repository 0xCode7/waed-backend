const express = require("express");
const auth = require("../controllers/authController");
const site = require("../controllers/siteController");
const initiatives = require("../controllers/publicInitiativeController");
const contact = require("../controllers/contactController");

const router = express.Router();
const manage = [auth.protect, auth.allowPermission("site_content")];

// عام (بدون تسجيل دخول)
router.get("/public", site.getPublic);
router.get("/media/:id", site.getMedia);
router.post("/join-requests", site.createJoinRequest);
router.post("/join-requests/track", site.trackJoinRequest);
router.post("/contact-messages", contact.create);
router.get("/initiatives/:id", initiatives.get);
router.post("/initiatives/:id/join", initiatives.join);
router.post("/initiatives/:id/checkin", initiatives.checkin);

// إدارة المحتوى وطلبات الانضمام (الإدارة أو صلاحية site_content)
router.route("/content").get(...manage, site.getContent).put(...manage, site.updateContent);
router.post("/media", ...manage, express.raw({ type: () => true, limit: "4mb" }), site.uploadMedia);
router.get("/media/:id/preview", ...manage, site.previewMedia);
router.get("/join-requests", ...manage, site.listJoinRequests);
router.get("/join-requests/:id/placement", ...manage, site.joinPlacement);
router.post("/join-requests/:id/enroll", ...manage, site.enrollJoinRequest);
router.patch("/join-requests/:id", ...manage, site.updateJoinRequest);
router.get("/contact-messages", ...manage, contact.list);
router.patch("/contact-messages/:id", ...manage, contact.update);

module.exports = router;
