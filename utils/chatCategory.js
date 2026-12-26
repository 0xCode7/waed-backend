// فئة إشعارات المحادثة وحالة كتمها — مشتركة بين الرسائل وإشعارات التطبيق
const memberMuted = (member, now = Date.now()) => Boolean(member?.muteForever || (member?.mutedUntil && new Date(member.mutedUntil).getTime() > now));
const messageCategory = (conversation) => (conversation.type === "direct" ? "directMessages" : conversation.program ? "programMessages" : "halaqaMessages");

module.exports = { memberMuted, messageCategory };
