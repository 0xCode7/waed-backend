const express = require('express');
const auth = require('../controllers/authController');
const c = require('../controllers/liveController');

// WAED Live — كل الأدوار تقرأ ضمن نطاقها؛ الإنشاء للطاقم؛ الإدارة لمديري الاجتماع (يُتحقق في الـcontroller).
// الـwebhook مُركّب في app.js قبل express.json لأنه يحتاج الجسم الخام.
// الميزة خاملة حتى تهيئة خادم الوسائط (on): 503 قبل أي كتابة. يبقى متاحًا دائمًا: الحالة، والتشغيل للإدارة،
// وإلغاء/إنهاء ومراجعة حضور اجتماعات قائمة (تنظيف بعد إيقاف الخدمة) — بلا أي إشعارات وهي خاملة.
const router = express.Router();
const staff = auth.allowTo('admin', 'teacher', 'supervisor');
const on = c.requireEnabled;
router.use(auth.protect);
router.get('/status', c.status);
router.get('/ops', auth.allowTo('admin'), c.ops);
router.get('/invitees', on, staff, c.invitees);
router.post('/sessions/:sessionId/start', on, staff, c.startForSession);
router.route('/meetings').get(on, c.listMeetings).post(on, staff, c.createMeeting);
router.route('/meetings/:id').get(on, c.getMeeting).patch(on, staff, c.updateMeeting);
router.post('/meetings/:id/cancel', staff, c.cancelMeeting);
router.post('/meetings/:id/start', on, staff, c.start);
router.post('/meetings/:id/end', staff, c.end);
router.post('/meetings/:id/join', on, c.join);
router.get('/meetings/:id/admission', on, c.admission);
router.get('/meetings/:id/state', on, c.state);
router.post('/meetings/:id/hand', on, c.hand);
router.post('/meetings/:id/chat', on, c.chat);
router.post('/meetings/:id/moderate', on, staff, c.moderate);
router.get('/meetings/:id/attendance', staff, c.attendance);
router.post('/meetings/:id/attendance-reviewed', staff, c.markReviewed);
module.exports = router;
