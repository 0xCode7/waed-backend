const express = require('express');
const auth = require('../controllers/authController'); const c = require('../controllers/educationalExpansionController'); const l = require('../controllers/listeningController');
const r = express.Router();
// بيانات عامة آمنة ومحددة المصدر؛ لا تعمل كوكيل ولا تكشف بيانات تعليمية.
r.get('/audio/reciters', c.audioCatalog); r.get('/audio/track', c.audioTrack); r.get('/audio/timings', c.audioTimings);
r.use(auth.protect);
// واجبات الاستماع: النطاق يُفرض داخل الـcontroller لكل دور (Phase 07a)
r.route('/listening').get(l.listListening).post(auth.allowTo('admin','teacher','supervisor'), l.createListening);
r.route('/listening/:id').get(l.getListening).patch(auth.allowTo('admin','teacher','supervisor'), l.updateListening);
r.patch('/listening/:id/progress', auth.allowTo('student','parent'), l.progressListening);
// النماذج: للموظفين فقط؛ التعبئة حسب نوع النموذج والدور (utils/formRules)
r.route('/forms').get(auth.allowTo('admin','teacher','supervisor'), c.listForms).post(auth.allowTo('admin'), c.createForm); r.patch('/forms/:id', auth.allowTo('admin'), c.updateForm);
r.post('/forms/:id/responses', auth.allowTo('admin','teacher','supervisor'), c.submitForm);
r.get('/responses', auth.allowTo('admin','supervisor','teacher'), c.listResponses); r.get('/responses/:id', auth.allowTo('admin','supervisor','teacher'), c.getResponse);
r.route('/supervision').get(auth.allowTo('admin','supervisor','teacher'), c.listVisits).post(auth.allowTo('supervisor'), c.createVisit);
r.get('/supervision/:id', auth.allowTo('admin','supervisor','teacher'), c.getVisit); r.patch('/supervision/:id/improvement/:actionId', auth.allowTo('admin','supervisor','teacher'), c.updateImprovement);
// الأتمتة: الإدارة أو صلاحية «automation» (Phase 07)
const automationManage = auth.allowPermission('automation');
r.get('/automation/catalog', automationManage, c.automationCatalog);
r.route('/automation/rules').get(automationManage, c.listRules).post(automationManage, c.createRule); r.patch('/automation/rules/:id', automationManage, c.updateRule); r.post('/automation/rules/:id/simulate', automationManage, c.simulateRule);
r.get('/automation/runs', automationManage, c.listRunsPaged); r.post('/automation/runs/:id/retry', automationManage, c.retryRun); r.get('/automation/follow-up', automationManage, c.listRuns);
module.exports = r;
