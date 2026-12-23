// محرك الأتمتة (Phase 07) — خفيف ومبني على الأحداث داخل عملية الـAPI، بلا Redis أو طوابير خارجية.
// - emit: يُستدعى بعد نجاح العملية الأصلية فقط، لا يرمي أخطاء ولا يؤخر الرد (setImmediate).
// - كل (قاعدة × حدث) سجل AutomationRun واحد بفهرس فريد ← لا تنفيذ مكرر مع تكرار الحدث أو تزامنه.
// - التنفيذ يُحجز ذريًا، بمهلة زمنية، و3 محاولات بحد أقصى بفواصل متزايدة؛ الفشل النهائي يُبلغ الإدارة مرة واحدة.
// - القواعد القديمة بلا activatedAt لا تُنفذ أبدًا؛ التفعيل صريح بعد التحقق.
// - منع الحلقات: الحدث الصادر من داخل تنفيذ قاعدة يحمل عمق السلسلة (AsyncLocalStorage + payload._chain)،
//   ويُسمح بخطوة واحدة فقط (مثل: تكريم آلي ← حدث «نشر تكريم» ← إشعار). أي حدث أعمق يُسجل ويُهمل.
const { AsyncLocalStorage } = require('node:async_hooks');
const mongoose = require('mongoose');
const { AutomationRule, AutomationRun } = require('../models/educationalExpansionModel');
const { validateRule, EVENTS } = require('./automationRules');

const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [60 * 1000, 5 * 60 * 1000, 30 * 60 * 1000];
const ACTION_TIMEOUT_MS = 60 * 1000;
const RULES_PER_EVENT = 50;
const MAX_CHAIN = 1;
const chain = new AsyncLocalStorage();

const eventIdOf = (event, p) => {
  const key = p.seq !== undefined ? `${p.session}:${p.seq}` : p.session || p.assignment || p.action || p.entry || p.award || (p.program && p.member && `${p.program}:${p.member}`) || p.initiative || (p.period && `${p.period.from}:${p.period.to}`);
  return key ? `${event}:${key}` : null;
};

function emit(event, payload = {}) {
  if (process.env.AUTOMATION_DISABLED === '1' || !EVENTS[event]) return false;
  const depth = (chain.getStore()?.depth ?? -1) + 1;
  if (depth > MAX_CHAIN) { console.warn(`[automation] dropped chained event ${event} (depth ${depth})`); return false; }
  const data = depth ? { ...payload, _chain: depth } : payload;
  setImmediate(() => { handle(event, data).catch((error) => console.error(`[automation] ${event}: ${error.message}`)); });
  return true;
}

async function handle(event, payload) {
  if (mongoose.connection.readyState !== 1) return [];
  const eventId = eventIdOf(event, payload);
  if (!eventId) return [];
  const rules = await AutomationRule.find({ event, enabled: true, activatedAt: { $exists: true } }).limit(RULES_PER_EVENT).lean();
  const runs = [];
  for (const rule of rules) {
    // سجل واحد لكل قاعدة وحدث (upsert على الفهرس الفريد) — الحدث المكرر لا ينشئ تنفيذًا جديدًا
    const res = await AutomationRun.updateOne(
      { rule: rule._id, eventId },
      { $setOnInsert: { rule: rule._id, eventId, event, payload: JSON.parse(JSON.stringify(payload)), status: 'pending', attempts: 0 } },
      { upsert: true },
    ).catch((error) => { if (error.code === 11000) return { upsertedCount: 0 }; throw error; });
    if (!res.upsertedCount) continue;
    const run = await AutomationRun.findOne({ rule: rule._id, eventId });
    runs.push(await execute(run._id));
  }
  return runs;
}

// تنفيذ (أو إعادة تنفيذ) سجل — الحجز الذري يمنع تنفيذين متزامنين لنفس السجل
async function execute(runId, { force = false } = {}) {
  const run = await AutomationRun.findOneAndUpdate(
    { _id: runId, status: { $in: ['pending', 'failed'] }, ...(force ? {} : { attempts: { $lt: MAX_ATTEMPTS } }) },
    { $set: { status: 'running', startedAt: new Date() }, $inc: { attempts: 1 } },
    { returnDocument: 'after' },
  );
  if (!run) return null;
  const rule = await AutomationRule.findById(run.rule).lean();
  // قاعدة غير مفعّلة (متوقفة، محذوفة، أو قديمة بلا تفعيل صريح): يُغلق السجل بهدوء دون أي إجراء،
  // ودون إعادة محاولة آلية أو تغيير عدادات القاعدة أو تنبيه الإدارة. الإعادة اليدوية متاحة بعد التفعيل.
  if (!rule || !rule.enabled || !rule.activatedAt) {
    const error = 'القاعدة غير مفعّلة — لم يُنفذ أي إجراء';
    await AutomationRun.updateOne({ _id: run._id }, { $set: { status: 'failed', error, finishedAt: new Date(), attempts: Math.max(run.attempts, MAX_ATTEMPTS) }, $unset: { nextAttemptAt: 1 } });
    return { run: String(run._id), status: 'failed', result: null, error, inactive: true };
  }
  let status = 'succeeded'; let result = null; let error = null;
  try {
    const { conditions, config } = validateRule(rule);
    const { runAction } = require('./automationActions');
    result = await Promise.race([
      chain.run({ depth: Number(run.payload?._chain) || 0 }, () => runAction({ rule: { ...rule, conditions, config }, event: run.event, payload: run.payload || {}, run })),
      new Promise((_, reject) => setTimeout(() => reject(new Error('تجاوز التنفيذ المهلة المسموحة')), ACTION_TIMEOUT_MS)),
    ]);
  } catch (e) { status = 'failed'; error = String(e.message || e).slice(0, 500); }
  const finished = new Date();
  const final = status === 'failed' && run.attempts >= MAX_ATTEMPTS;
  await AutomationRun.updateOne({ _id: run._id }, {
    $set: { status, result, error, finishedAt: finished, ...(status === 'failed' && !final ? { nextAttemptAt: new Date(finished.getTime() + BACKOFF_MS[Math.min(run.attempts - 1, BACKOFF_MS.length - 1)]) } : {}) },
    ...(status === 'succeeded' || final ? { $unset: { nextAttemptAt: 1 } } : {}),
  });
  if (rule) await AutomationRule.updateOne({ _id: rule._id }, { $set: { lastRunAt: finished, lastStatus: status }, $inc: { runCount: 1, ...(status === 'failed' ? { failCount: 1 } : {}) } });
  if (final) await reportFailure(rule, run, error);
  return { run: String(run._id), status, result, error };
}

// فشل نهائي بعد كل المحاولات: إشعار الإدارة مرة واحدة لكل سجل (بلا بيانات طلاب)
async function reportFailure(rule, run, error) {
  const User = require('../models/userModel');
  const { notify } = require('./notify');
  const admins = await User.find({ role: 'admin', active: true }).select('_id').lean();
  await notify(admins.map((a) => ({ user: a._id, type: 'automation', key: `automation:failed:${run._id}:${a._id}`, title: `تعذر تنفيذ قاعدة أتمتة: ${rule?.name || 'قاعدة'}`, body: (error || '').slice(0, 200), link: '/dashboard/education?tab=automation' })));
}

// إعادة المحاولة المجدولة + استرداد التنفيذات العالقة (محدودة العدد في كل دورة)
async function retryDue(limit = 20) {
  const stale = new Date(Date.now() - 10 * 60 * 1000);
  await AutomationRun.updateMany({ status: 'running', startedAt: { $lt: stale } }, { $set: { status: 'failed', error: 'انقطع التنفيذ قبل اكتماله', nextAttemptAt: new Date() } });
  const due = await AutomationRun.find({ status: { $in: ['failed', 'pending'] }, attempts: { $lt: MAX_ATTEMPTS }, $or: [{ nextAttemptAt: { $lte: new Date() } }, { status: 'pending', createdAt: { $lt: new Date(Date.now() - 60 * 1000) } }] }).limit(limit).select('_id').lean();
  const out = [];
  for (const r of due) out.push(await execute(r._id));
  return { retried: out.filter(Boolean).length };
}

module.exports = { emit, handle, execute, retryDue, eventIdOf, MAX_ATTEMPTS, chain };
