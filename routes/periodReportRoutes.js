const express = require('express');
const auth = require('../controllers/authController');
const c = require('../controllers/periodReportController');

const router = express.Router();
const staff = auth.allowTo('admin', 'teacher', 'supervisor');
// القراءة لكل الأدوار ضمن النطاق (الأسرة: المنشور فقط)، والتوليد والنشر للطاقم
router.use(auth.protect);
router.post('/generate', staff, c.generateReports);
router.get('/', c.listReports);
router.route('/:id').get(c.getReport).patch(staff, c.updateReport);
module.exports = router;
