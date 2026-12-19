const express = require('express');
const auth = require('../controllers/authController'); const c = require('../controllers/educationalExpansionController');
const r = express.Router();
// بيانات عامة آمنة ومحددة المصدر؛ لا تعمل كوكيل ولا تكشف بيانات تعليمية.
r.get('/audio/reciters', c.audioCatalog); r.get('/audio/track', c.audioTrack);
r.use(auth.protect);
r.route('/listening').get(c.listListening).post(auth.allowTo('admin','teacher','supervisor'), c.createListening); r.patch('/listening/:id/progress', c.progressListening);
r.route('/forms').get(c.listForms).post(auth.allowTo('admin'), c.createForm); r.patch('/forms/:id', auth.allowTo('admin'), c.updateForm); r.post('/forms/:id/responses', c.submitForm);
r.get('/responses', auth.allowTo('admin','supervisor','teacher'), c.listResponses); r.get('/responses/:id', auth.allowTo('admin','supervisor','teacher'), c.getResponse);
r.route('/supervision').get(auth.allowTo('admin','supervisor','teacher'), c.listVisits).post(auth.allowTo('supervisor'), c.createVisit);
r.get('/supervision/:id', auth.allowTo('admin','supervisor','teacher'), c.getVisit); r.patch('/supervision/:id/improvement/:actionId', auth.allowTo('admin','supervisor','teacher'), c.updateImprovement);
r.route('/automation/rules').get(auth.allowTo('admin'), c.listRules).post(auth.allowTo('admin'), c.createRule); r.patch('/automation/rules/:id', auth.allowTo('admin'), c.updateRule); r.get('/automation/follow-up', auth.allowTo('admin'), c.listRuns);
module.exports = r;
