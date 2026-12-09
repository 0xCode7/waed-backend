// تسجيل العمليات الإدارية المهمة. لا يُسجل أبدًا: كلمات المرور، التوكنات، أو أي حقل سري.
// فشل التسجيل لا يُفشل العملية الأصلية، لكنه يُطبع في سجل الخادم.
const AuditLog = require("../models/auditLogModel");

const SECRET_KEYS = /pass(word)?|token|secret|hash|refresh/i;

function clean(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 4) return undefined;
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => clean(item, depth + 1));
  if (value instanceof Date) return value;
  if (typeof value === "object") {
    if (value._bsontype === "ObjectId" || value.constructor?.name === "ObjectId") return String(value);
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !SECRET_KEYS.test(key))
      .map(([key, item]) => [key, clean(item, depth + 1)]));
  }
  return value;
}

const same = (a, b) => JSON.stringify(clean(a) ?? null) === JSON.stringify(clean(b) ?? null);

// الفروق في حقول محددة بين نسختين
function diff(before, after, fields) {
  return fields
    .filter((field) => !SECRET_KEYS.test(field) && !same(before?.[field], after?.[field]))
    .map((field) => ({ field, from: clean(before?.[field]) ?? null, to: clean(after?.[field]) ?? null }));
}

// أسماء الحقول المرجعية حتى يكون السجل مقروءًا حتى لو تغيّرت الأسماء لاحقًا
const REF_MODELS = { halaqa: "Halaqa", parent: "User", teacher: "User", supervisor: "User" };
async function withLabels(changes) {
  const mongoose = require("mongoose");
  return Promise.all(changes.map(async (change) => {
    const model = REF_MODELS[change.field];
    if (!model) return change;
    const name = async (id) => {
      if (!id || !mongoose.isValidObjectId(String(id))) return undefined;
      const doc = await mongoose.model(model).findById(String(id)).select("name").lean();
      return doc?.name;
    };
    return { ...change, fromLabel: await name(change.from), toLabel: await name(change.to) };
  }));
}

async function record(user, { action, entity, summary, changes, meta }) {
  try {
    changes = await withLabels((changes || []).filter((item) => !SECRET_KEYS.test(item.field)));
    await AuditLog.create({
      actor: user._id,
      actorName: user.name,
      actorRole: user.role,
      action,
      entity: { type: entity.type, id: entity.id, label: entity.label },
      summary,
      changes,
      meta: clean(meta),
    });
  } catch (error) {
    console.error(`[audit] failed to record ${action}:`, error.message);
  }
}

module.exports = { record, diff, clean };
