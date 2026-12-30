const mongoose = require("mongoose");

// تقييم موحد لمقاطع الحفظ والمراجعة والتقييم العام
const GRADES = ["excellent", "very_good", "good", "weak", "repeat"];

// مقطع من القرآن: سورة ومن آية إلى آية (التحقق من حدود السورة في utils/education.js)
const portionFields = {
  surah: { type: Number, min: 1, max: 114 },
  fromAyah: { type: Number, min: 1, max: 286 },
  toAyah: { type: Number, min: 1, max: 286 },
  // المراجعة البعيدة ممكن تمتد لأكتر من سورة: من أول surah لآخر toSurah (toAyah آية في toSurah)
  toSurah: { type: Number, min: 1, max: 114 },
};

// مقاطع متفرقة إضافية في نفس القسم (المراجعة)، بتقييم القسم نفسه
const extraSchema = new mongoose.Schema(portionFields, { _id: false });
const extraField = { type: [extraSchema], default: undefined };

const gradedPortionSchema = new mongoose.Schema({
  ...portionFields,
  extra: extraField,
  grade: { type: String, enum: GRADES },
  // عدد الأخطاء في التسميع
  mistakes: { type: Number, min: 0, max: 99 },
}, { _id: false });

const portionSchema = new mongoose.Schema({ ...portionFields, extra: extraField }, { _id: false });

module.exports = { GRADES, gradedPortionSchema, portionSchema };
