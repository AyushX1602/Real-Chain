// ─────────────────────────────────────────────────────────────────────────────
// reconciliation.routes.js — Admin API routes mounted at
// /api/admin/reconciliation
// ─────────────────────────────────────────────────────────────────────────────

const express = require("express");
const rateLimit = require("express-rate-limit");
const router = express.Router();
const ctrl = require("../controllers/reconciliation.controller");
const {
  requireReconciliationRead,
  requireReconciliationAdmin,
} = require("../middleware/reconciliationAuth");

const adminWriteLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Reconciliation admin write rate limit exceeded." },
});

// Owner/Admin read: powers the lightweight "Blockchain Verified" badge on /owner
router.get("/health", requireReconciliationRead, ctrl.getHealth);

// Strict Platform Admin only: full reconciliation console, history, audit & repairs
router.get("/summary", requireReconciliationAdmin, ctrl.getSummary);
router.get("/runs", requireReconciliationAdmin, ctrl.listRuns);
router.get("/discrepancies", requireReconciliationAdmin, ctrl.listDiscrepancies);
router.get("/discrepancies/:id", requireReconciliationAdmin, ctrl.getDiscrepancyById);
router.get("/audit-logs", requireReconciliationAdmin, ctrl.listAuditLogs);
router.get("/export", requireReconciliationAdmin, ctrl.exportReport);

// One-click sync for the Owner Dashboard badge (DB-only, allowlisted repairs)
const syncLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 6,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Please wait a moment before syncing again." },
});
router.post("/sync-now", syncLimiter, requireReconciliationRead, ctrl.syncNow);

router.post("/run", adminWriteLimiter, requireReconciliationAdmin, ctrl.triggerRun);
router.post("/discrepancies/:id/preview", adminWriteLimiter, requireReconciliationAdmin, ctrl.previewRepair);
router.post("/discrepancies/:id/repair", adminWriteLimiter, requireReconciliationAdmin, ctrl.repairDiscrepancy);

module.exports = router;
