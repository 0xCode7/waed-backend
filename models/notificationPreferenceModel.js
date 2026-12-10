const mongoose = require("mongoose");

const preferenceSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
  directMessages: { type: Boolean, default: true },
  halaqaMessages: { type: Boolean, default: true },
  programMessages: { type: Boolean, default: true },
  homework: { type: Boolean, default: true },
  requests: { type: Boolean, default: true },
  complaints: { type: Boolean, default: true },
  announcements: { type: Boolean, default: true },
  quietHours: {
    enabled: { type: Boolean, default: false },
    start: { type: String, default: "22:00", match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    end: { type: String, default: "07:00", match: /^([01]\d|2[0-3]):[0-5]\d$/ },
  },
}, { timestamps: true });

module.exports = mongoose.model("NotificationPreference", preferenceSchema);
