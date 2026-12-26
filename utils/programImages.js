// صورة البرنامج (غلافه): ملف SiteMedia تختاره الإدارة. لا يُعرض منها إلا ما اجتاز الفحص.
const SiteMedia = require("../models/siteMediaModel");

const mediaUrl = (id) => (id ? `/site/media/${id}` : null);

async function cleanImageIds(ids) {
  if (!ids.length) return new Set();
  return new Set((await SiteMedia.find({ _id: { $in: ids }, scanStatus: "clean" }).select("_id").lean()).map((m) => String(m._id)));
}

// يضيف image (مسار جاهز للعرض أو null) لكل برنامج (كائنات lean)
async function withImages(programs) {
  const list = programs.filter(Boolean);
  const clean = await cleanImageIds([...new Set(list.map((p) => p.imageId).filter(Boolean).map(String))]);
  list.forEach((p) => { p.image = p.imageId && clean.has(String(p.imageId)) ? mediaUrl(p.imageId) : null; });
  return programs;
}

module.exports = { mediaUrl, cleanImageIds, withImages };
