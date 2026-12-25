const mongoose = require("mongoose");
const { SERVICE_KEYS } = require("../utils/publicServices");

// محتوى الموقع العام (وثيقة واحدة key = "main"). كل قسم له visible؛ الافتراضي مخفي وفارغ
// (لا نخترع إنجازات أو أرقامًا أو شهادات — الإدارة تكتب المحتوى الحقيقي وتنشره).
const { Schema } = mongoose;
const text = (max) => ({ type: String, trim: true, maxlength: max, default: "" });
const media = { type: Schema.Types.ObjectId, ref: "SiteMedia", default: null };

const siteContentSchema = new Schema({
  key: { type: String, required: true, unique: true, default: "main" },
  hero: {
    visible: { type: Boolean, default: true },
    title: text(120),
    subtitle: text(400),
    imageId: media,
  },
  about: {
    visible: { type: Boolean, default: false },
    text: text(2000),
    vision: text(600),
    mission: text(600),
  },
  features: {
    visible: { type: Boolean, default: false },
    items: [{ _id: false, title: text(80), text: text(300) }],
  },
  programs: {
    visible: { type: Boolean, default: false },
    // النشر للعامة مستقل عن حالة البرنامج الإدارية
    items: [{
      _id: false,
      program: { type: Schema.Types.ObjectId, ref: "Program", required: true },
      published: { type: Boolean, default: false },
      summary: text(400),
      imageId: media,
      imageAlt: text(160),
      order: { type: Number, min: 0, max: 9999, default: 0 },
    }],
  },
  initiatives: {
    visible: { type: Boolean, default: false },
    items: [{
      _id: false,
      initiative: { type: Schema.Types.ObjectId, ref: "Initiative", required: true },
      published: { type: Boolean, default: false },
      summary: text(400),
      imageId: media,
      imageAlt: text(160),
      order: { type: Number, min: 0, max: 9999, default: 0 },
    }],
  },
  news: {
    visible: { type: Boolean, default: false },
    items: [{
      title: text(120), body: text(1500),
      day: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
      imageId: media,
      published: { type: Boolean, default: false },
    }],
  },
  // «واعد بالأرقام»: أرقام مجمّعة من المنصة (من غير أي أسماء)، مخفية لحد ما الإدارة تفعّلها
  stats: { visible: { type: Boolean, default: false } },
  faq: {
    visible: { type: Boolean, default: false },
    items: [{ _id: false, q: text(200), a: text(1000) }],
  },
  contact: {
    visible: { type: Boolean, default: false },
    phone: text(32), whatsapp: text(32), email: text(120), address: text(300), mapUrl: text(500),
    socials: { facebook: text(300), instagram: text(300), youtube: text(300), telegram: text(300) },
  },
  join: {
    enabled: { type: Boolean, default: true },
    intro: text(500),
  },
  services: {
    visible: { type: Boolean, default: true },
    items: [{ _id: false, key: { type: String, enum: SERVICE_KEYS, required: true }, visible: { type: Boolean, default: true }, order: { type: Number, min: 0, max: 99, default: 0 } }],
  },
  updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
}, { timestamps: true });

module.exports = mongoose.model("SiteContent", siteContentSchema);
