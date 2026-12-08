require("dotenv").config({ path: "config/.env" });
const { dbConnection } = require("./config/db");
const app = require("./app");

const PORT = process.env.PORT || 3000;
// HOST=127.0.0.1 في الإنتاج يمنع الوصول المباشر للمنفذ من خارج السيرفر (كل الطلبات تمر عبر nginx).
// بدون HOST يفضل السلوك القديم (كل الواجهات).
const HOST = process.env.HOST || undefined;

dbConnection()
  .then(() => app.listen(PORT, HOST, () => console.log(`Server running on port ${PORT}${HOST ? ` (${HOST})` : ""}`)))
  .catch((error) => {
    console.error(`Database connection failed: ${error.message}`);
    process.exit(1);
  });
