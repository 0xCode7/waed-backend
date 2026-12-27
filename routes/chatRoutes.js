const express = require("express");
const auth = require("../controllers/authController");
const chat = require("../controllers/chatController");
const admin = require("../controllers/chatAdminController");

const router = express.Router();

router.use(auth.protect);

router.get("/stream", chat.stream);
router.get("/conversations", chat.listConversations);
router.get("/unread", chat.unreadTotal);
router.post("/delivered", chat.markDelivered);
router.get("/contacts", chat.listContacts);
router.post("/direct", chat.openDirect);
router.get("/conversations/:id", chat.getConversation);
router.get("/conversations/:id/messages", chat.listMessages);
router.post("/conversations/:id/messages", chat.sendMessage);
router.get("/conversations/:id/search", chat.searchMessages);
router.post("/conversations/:id/read", chat.markRead);
router.get("/conversations/:id/receipts", chat.conversationReceipts);
router.patch("/conversations/:id/mute", chat.muteConversation);
// الملف يُرسل كجسم خام (بدون multipart) — الحد الأعلى العام هنا، والحد الفعلي لكل نوع في الـcontroller
router.post("/conversations/:id/attachments", express.raw({ type: () => true, limit: "31mb" }), chat.uploadAttachment);
router.get("/attachments/:id", chat.downloadAttachment);
router.delete("/messages/:id", chat.deleteMessage);
router.get("/messages/:id/receipts", chat.messageReceipts);
router.put("/messages/:id/reaction", chat.reactToMessage);

router.use("/admin", auth.allowTo("admin"));
router.get("/admin/rooms", admin.listRooms);
router.get("/admin/candidates", admin.searchCandidates);
router.post("/admin/rooms", admin.createRoom);
router.get("/admin/rooms/:id", admin.getRoom);
router.patch("/admin/rooms/:id", admin.updateRoom);
router.get("/admin/rooms/:id/candidates", admin.candidates);
router.post("/admin/rooms/:id/members", admin.addMember);
router.post("/admin/rooms/:id/members/batch", admin.addMembers);
router.delete("/admin/rooms/:id/members/:userId", admin.removeMember);

module.exports = router;
