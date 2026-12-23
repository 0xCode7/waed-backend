const express = require('express');
const auth = require('../controllers/authController');
const c = require('../controllers/achievementController');

// الإنجازات: كل الأدوار، والنطاق يُفرض داخل الـcontroller
const router = express.Router();
router.use(auth.protect);
router.get('/:studentId', c.forStudent);
module.exports = router;
