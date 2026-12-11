const express = require("express");
const auth = require("../controllers/authController");
const finance = require("../controllers/financeController");

const router = express.Router();
router.use(auth.protect);

// ولي الأمر: كشف حساب وإيصالات أبنائه فقط (التحقق في الـcontroller). الباقي لصلاحية finance أو الإدارة.
router.get("/students/:id/statement", auth.allowTo("admin", "teacher", "supervisor", "parent"), finance.getStatement);
router.get("/payments/:id/receipt", auth.allowTo("admin", "teacher", "supervisor", "parent"), finance.getReceipt);
router.get("/payouts/mine", auth.allowTo("teacher", "supervisor"), finance.myPayouts);
router.get("/payouts/payments/:paymentId/receipt", auth.allowTo("admin", "teacher", "supervisor"), finance.getPayoutReceipt);

router.use(auth.allowPermission("finance"));
router.get("/overview", finance.getOverview);
router.get("/reports", finance.getReport);
router.route("/settings").get(finance.getSettings).put(finance.updateSettings);
router.route("/fee-plans").get(finance.listFeePlans).post(finance.createFeePlan);
router.patch("/fee-plans/:id", finance.updateFeePlan);
router.get("/students", finance.listBalances);
router.post("/charges/generate", finance.generateCharges);
router.post("/charges", finance.createCharge);
router.post("/charges/:id/void", finance.voidCharge);
router.route("/payments").get(finance.listPayments).post(finance.createPayment);
router.post("/payments/:id/void", finance.voidPayment);
router.post("/payments/:id/correct", finance.correctPayment);
router.route("/expenses").get(finance.listExpenses).post(finance.createExpense);
router.post("/expenses/:id/void", finance.voidExpense);
router.post("/expenses/:id/correct", finance.correctExpense);
router.get("/staff", finance.listStaff);
router.post("/staff/rules", finance.createStaffRule);
router.patch("/staff/rules/:id", finance.updateStaffRule);
router.get("/payouts", finance.listPayouts);
router.post("/payouts/compute", finance.computePayouts);
router.patch("/payouts/:id", finance.updatePayout);
router.post("/payouts/:id/approve", finance.approvePayout);
router.post("/payouts/:id/pay", finance.payPayout);
router.post("/payouts/pay/bulk", finance.bulkPayPayouts);
router.post("/payouts/payments/:paymentId/void", finance.voidPayoutPayment);
router.post("/payouts/:id/void", finance.voidPayout);
router.get("/treasury", finance.getTreasury);
router.post("/treasury/entries", finance.createTreasuryEntry);
router.post("/treasury/entries/:id/void", finance.voidTreasuryEntry);

module.exports = router;
