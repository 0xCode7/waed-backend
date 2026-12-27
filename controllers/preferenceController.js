const UserPreference = require("../models/userPreferenceModel");
const catchAsync = require("../utils/catchAsync");
const AppError = require("../utils/appError");

const KEY = /^[a-z][a-z0-9-]{0,39}$/;
const MAX_KEYS = 40;
const MAX_ITEM = 40 * 1024;
const MAX_TOTAL = 200 * 1024;
const size = (text) => Buffer.byteLength(text, "utf8");

const view = (items, keys = [...items.keys()]) => Object.fromEntries(keys.map((key) => [key, { value: JSON.parse(items.get(key).json), at: items.get(key).at }]));

exports.getMine = catchAsync(async (req, res) => {
  const doc = await UserPreference.findOne({ user: req.user._id });
  res.json({ success: true, data: { items: doc ? view(doc.items) : {} } });
});

// { items: { key: value } }: يحدّث المفاتيح المرسلة فقط ويترك الباقي. at = وقت الخادم، يعرف به أي هاتف آخر أن القيمة تغيّرت
exports.saveMine = catchAsync(async (req, res) => {
  const sent = req.body?.items;
  const keys = sent && typeof sent === "object" && !Array.isArray(sent) ? Object.keys(sent) : [];
  if (!keys.length || keys.length > MAX_KEYS || !keys.every((key) => KEY.test(key))) throw new AppError("الإعدادات المرسلة غير صحيحة", 400);
  const json = Object.fromEntries(keys.map((key) => [key, JSON.stringify(sent[key])]));
  if (keys.some((key) => size(json[key]) > MAX_ITEM)) throw new AppError("الإعدادات أكبر من المسموح", 413);

  const user = req.user._id;
  const current = await UserPreference.findOne({ user });
  const total = new Map([...(current?.items || [])].map(([key, item]) => [key, size(item.json)]));
  keys.forEach((key) => total.set(key, size(json[key])));
  if (total.size > MAX_KEYS || [...total.values()].reduce((a, b) => a + b, 0) > MAX_TOTAL) throw new AppError("الإعدادات أكبر من المسموح", 413);

  const at = Date.now();
  // كل مفتاح في مكانه: هاتفان يحفظان مفتاحين مختلفين معًا لا يمسح أحدهما الآخر
  const update = { $set: Object.fromEntries(keys.map((key) => [`items.${key}`, { json: json[key], at }])) };
  const save = () => UserPreference.findOneAndUpdate({ user }, update, { upsert: true, returnDocument: "after" });
  const doc = await save().catch((error) => { if (error.code === 11000) return save(); throw error; });
  res.json({ success: true, message: "تم حفظ الإعدادات", data: { items: view(doc.items, keys) } });
});
