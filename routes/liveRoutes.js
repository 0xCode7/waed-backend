const express = require('express');
const auth = require('../controllers/authController');
const c = require('../controllers/liveController');

// WAED Live — كل الأدوار تقرأ ضمن نطاقها؛ الإنشاء للطاقم؛ الإدارة لمديري الاجتماع (يُتحقق في الـcontroller).
// الـwebhook مُركّب في app.js قبل express.json لأنه يحتاج الجسم الخام.
const router = express.Router();
const staff = auth.allowTo('admin', 'teacher', 'supervisor');
router.use(auth.protect);
router.get('/ops', auth.allowTo('admin'), c.ops);
router.get('/invitees', staff, c.invitees);
router.post('/sessions/:sessionId/start', staff, c.startForSession);
router.route('/meetings').get(c.listMeetings).post(staff, c.createMeeting);
router.route('/meetings/:id').get(c.getMeeting).patch(staff, c.updateMeeting);
router.post('/meetings/:id/cancel', staff, c.cancelMeeting);
router.post('/meetings/:id/start', staff, c.start);
router.post('/meetings/:id/end', staff, c.end);
router.post('/meetings/:id/join', c.join);
router.get('/meetings/:id/admission', c.admission);
router.get('/meetings/:id/state', c.state);
router.post('/meetings/:id/hand', c.hand);
router.post('/meetings/:id/chat', c.chat);
router.post('/meetings/:id/moderate', staff, c.moderate);
router.get('/meetings/:id/attendance', staff, c.attendance);
router.post('/meetings/:id/attendance-reviewed', staff, c.markReviewed);
module.exports = router;
