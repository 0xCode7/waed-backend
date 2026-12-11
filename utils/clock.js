// ساعة الخادم القابلة للحقن في الاختبارات فقط. كل قرارات الوقت في المبادرات تعتمد عليها، لا على ساعة الجهاز.
let override = null;

const now = () => (override ? new Date(override) : new Date());

function setNowForTests(value) {
  if (process.env.NODE_ENV === "production") throw new Error("clock override is not allowed in production");
  override = value ? new Date(value).getTime() : null;
}

module.exports = { now, setNowForTests };
