// التفاعلات المسموحة على الرسائل، بنفس ترتيب ظهورها في الواجهة
const REACTIONS = ["👍", "❤️", "🤲", "🌟", "😊", "👏"];

// [{ user, emoji }] ← [{ emoji, count, users }] بترتيب القائمة الثابت
const reactionsView = (list) => REACTIONS.map((emoji) => {
  const users = (list || []).filter((item) => item.emoji === emoji).map((item) => item.user);
  return { emoji, count: users.length, users };
}).filter((item) => item.count);

module.exports = { REACTIONS, reactionsView };
