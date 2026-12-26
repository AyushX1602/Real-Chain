// ─────────────────────────────────────────────────────────────────────────────
// reconciliation.controller.js — Express controllers for
// /api/admin/reconciliation/*.
//
// Guarantees:
//   - Input validation & sanitization (no raw Mongo operator injection)
//   - BigInt-safe JSON serialization
//   - Long-running reconciliation runs return 202 with runId immediately
//   - CSV export escapes formula-injection characters
// ─────────────────────────────────────────────────────────────────────────────

const mongoose = require("mongoose");
const ReconciliationRun = require("../models/ReconciliationRun");
const ReconciliationDiscrepancy = require("../models/ReconciliationDiscrepancy");
const ReconciliationAuditLog = require("../models/ReconciliationAuditLog");
const {
  DISCREPANCY_CATEGORIES,
  DISCREPANCY_SEVERITIES,
  DISCREPANCY_STATUSES,
} = ReconciliationDiscrepancy;
const reconciliationJob = require("../jobs/reconciliation.job");
const {
  computeConsistencyPercent,
  serializeSafe,
} = require("../services/reconciliation/financial-utils");
const { loadReconciliationConfig } = require("../config/reconciliation");

const ALLOWED_SORT_FIELDS = new Set(["lastDetectedAt", "firstDetectedAt", "severity", "status", "category", "propertyId"]);

function isDbReady() {
  return mongoose.connection.readyState === 1;
}

function parsePagination(query, defaultLimit = 25, maxLimit = 100) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(Math.max(1, parseInt(query.limit, 10) || defaultLimit), maxLimit);
  return { page, limit, skip: (page - 1) * limit };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  let s = String(value);
  // Neutralize CSV formula injection
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function buildDiscrepancyFilter(query) {
  const filter = {};
  if (query.status && DISCREPANCY_STATUSES.includes(String(query.status).toUpperCase())) {
    filter.status = String(query.status).toUpperCase();
  }
  if (query.severity && DISCREPANCY_SEVERITIES.includes(String(query.severity).toUpperCase())) {
    filter.severity = String(query.severity).toUpperCase();
  }
  if (query.category && DISCREPANCY_CATEGORIES.includes(String(query.category).toUpperCase())) {
    filter.category = String(query.category).toUpperCase();
  }
  if (query.propertyId != null && query.propertyId !== "") {
    const pid = Number(query.propertyId);
    if (Number.isInteger(pid) && pid >= 0) filter.propertyId = pid;
  }
  if (query.search && String(query.search).trim()) {
    const rx = new RegExp(escapeRegex(String(query.search).trim().slice(0, 80)), "i");
    filter.$or = [
      { discrepancyId: rx },
      { entityId: rx },
      { wallet: rx },
      { transactionHash: rx },
      { description: rx },
    ];
  }
  return filter;
}

// GET /api/admin/reconciliation/health
async function getHealth(_req, res) {
  const config = loadReconciliationConfig();
  const schedule = reconciliationJob.getScheduleStatus();
  if (!isDbReady()) {
    return res.status(200).json({
      health: "UNAVAILABLE",
      mongodb: "disconnected",
      schedule,
      config: {
        enabled: config.enabled,
        intervalMs: config.intervalMs,
        autoRepair: config.autoRepair,
        confirmations: config.confirmations,
        batchSize: config.batchSize,
      },
      lastSuccessfulRun: null,
      unresolvedDiscrepancies: null,
      criticalDiscrepancies: null,
      consistencyPercent: null,
    });
  }

  try {
    const [latestRun, lastSuccess, unresolved, critical] = await Promise.all([
      ReconciliationRun.findOne({ status: { $ne: "SKIPPED_LOCKED" } }).sort({ startedAt: -1 }).lean(),
      ReconciliationRun.findOne({ status: { $in: ["COMPLETED", "COMPLETED_WITH_DISCREPANCIES"] } })
        .sort({ completedAt: -1 })
        .lean(),
      ReconciliationDiscrepancy.countDocuments({ status: { $in: ["DETECTED", "UNDER_REVIEW", "REPAIR_PENDING", "FAILED"] } }),
      ReconciliationDiscrepancy.countDocuments({
        status: { $in: ["DETECTED", "UNDER_REVIEW", "REPAIR_PENDING", "FAILED"] },
        severity: "CRITICAL",
      }),
    ]);

    const consistencyPercent = latestRun
      ? computeConsistencyPercent({
        matchedRecords: latestRun.matchedRecords,
        mismatchedRecords: latestRun.mismatchedRecords,
      })
      : null;

    let health = "UNKNOWN";
    if (!latestRun) health = "INITIALIZING";
    else if (latestRun.status === "FAILED" || latestRun.status === "DEGRADED" || critical > 0) health = "CRITICAL";
    else if (unresolved > 0) health = "WARNING";
    else if (consistencyPercent === 100 && latestRun.unverifiedRecords === 0) health = "HEALTHY";
    else health = "DEGRADED";

    return res.json(serializeSafe({
      health,
      mongodb: "connected",
      schedule,
      config: {
        enabled: config.enabled,
        intervalMs: config.intervalMs,
        autoRepair: config.autoRepair,
        confirmations: config.confirmations,
        batchSize: config.batchSize,
        maxReorgDepth: config.maxReorgDepth,
      },
      latestRun,
      lastSuccessfulRun: lastSuccess,
      unresolvedDiscrepancies: unresolved,
      criticalDiscrepancies: critical,
      consistencyPercent,
      indexerLagBlocks: latestRun?.indexerLagBlocks ?? null,
    }));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// GET /api/admin/reconciliation/summary
async function getSummary(_req, res) {
  if (!isDbReady()) {
    return res.status(503).json({ error: "Database not connected" });
  }
  try {
    const [latestRun, totalRuns, totalDisc, resolvedDisc, unresolvedDisc, criticalDisc, byCategory, bySeverity, recentRuns] = await Promise.all([
      ReconciliationRun.findOne({}).sort({ startedAt: -1 }).lean(),
      ReconciliationRun.countDocuments({}),
      ReconciliationDiscrepancy.countDocuments({}),
      ReconciliationDiscrepancy.countDocuments({ status: { $in: ["RESOLVED", "VERIFIED"] } }),
      ReconciliationDiscrepancy.countDocuments({ status: { $in: ["DETECTED", "UNDER_REVIEW", "REPAIR_PENDING", "FAILED"] } }),
      ReconciliationDiscrepancy.countDocuments({
        status: { $in: ["DETECTED", "UNDER_REVIEW", "REPAIR_PENDING", "FAILED"] },
        severity: "CRITICAL",
      }),
      ReconciliationDiscrepancy.aggregate([
        { $group: { _id: "$category", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      ReconciliationDiscrepancy.aggregate([
        { $group: { _id: "$severity", count: { $sum: 1 } } },
      ]),
      ReconciliationRun.find({ status: { $ne: "RUNNING" } })
        .sort({ startedAt: -1 })
        .limit(20)
        .select("runId startedAt durationMs totalRecordsChecked matchedRecords mismatchedRecords repairedRecords indexerLagBlocks status")
        .lean(),
    ]);

    const consistencyPercent = latestRun
      ? computeConsistencyPercent({
        matchedRecords: latestRun.matchedRecords,
        mismatchedRecords: latestRun.mismatchedRecords,
      })
      : null;

    const resolutionRate = totalDisc > 0 ? Math.round((resolvedDisc / totalDisc) * 10000) / 100 : null;

    return res.json(serializeSafe({
      totalRuns,
      totalRecordsChecked: latestRun?.totalRecordsChecked ?? 0,
      matchedRecords: latestRun?.matchedRecords ?? 0,
      mismatchedRecords: latestRun?.mismatchedRecords ?? 0,
      skippedRecords: latestRun?.skippedRecords ?? 0,
      unverifiedRecords: latestRun?.unverifiedRecords ?? 0,
      repairedRecords: latestRun?.repairedRecords ?? 0,
      totalDiscrepancies: totalDisc,
      resolvedDiscrepancies: resolvedDisc,
      unresolvedDiscrepancies: unresolvedDisc,
      criticalDiscrepancies: criticalDisc,
      consistencyPercent,
      resolutionRate,
      indexerLagBlocks: latestRun?.indexerLagBlocks ?? null,
      targetBlockNumber: latestRun?.targetBlockNumber ?? null,
      latestBlockNumber: latestRun?.latestBlockNumber ?? null,
      chainId: latestRun?.chainId ?? null,
      byCategory: byCategory.map((c) => ({ category: c._id, count: c.count })),
      bySeverity: bySeverity.map((s) => ({ severity: s._id, count: s.count })),
      recentRuns: recentRuns.reverse(),
      schedule: reconciliationJob.getScheduleStatus(),
    }));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// GET /api/admin/reconciliation/runs
async function listRuns(req, res) {
  if (!isDbReady()) return res.status(503).json({ error: "Database not connected" });
  try {
    const { page, limit, skip } = parsePagination(req.query, 20, 100);
    const filter = {};
    if (req.query.status) filter.status = String(req.query.status).toUpperCase().slice(0, 40);
    if (req.query.triggerType) filter.triggerType = String(req.query.triggerType).toUpperCase().slice(0, 20);

    const [rows, total] = await Promise.all([
      ReconciliationRun.find(filter).sort({ startedAt: -1 }).skip(skip).limit(limit).lean(),
      ReconciliationRun.countDocuments(filter),
    ]);
    return res.json(serializeSafe({ runs: rows, page, limit, total, totalPages: Math.ceil(total / limit) }));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// GET /api/admin/reconciliation/discrepancies
async function listDiscrepancies(req, res) {
  if (!isDbReady()) return res.status(503).json({ error: "Database not connected" });
  try {
    const { page, limit, skip } = parsePagination(req.query, 25, 100);
    const filter = buildDiscrepancyFilter(req.query);
    const sortBy = ALLOWED_SORT_FIELDS.has(String(req.query.sortBy)) ? String(req.query.sortBy) : "lastDetectedAt";
    const sortDir = String(req.query.sortDir).toLowerCase() === "asc" ? 1 : -1;

    const [rows, total] = await Promise.all([
      ReconciliationDiscrepancy.find(filter).sort({ [sortBy]: sortDir }).skip(skip).limit(limit).lean(),
      ReconciliationDiscrepancy.countDocuments(filter),
    ]);
    return res.json(serializeSafe({ discrepancies: rows, page, limit, total, totalPages: Math.ceil(total / limit) }));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// GET /api/admin/reconciliation/discrepancies/:id
async function getDiscrepancyById(req, res) {
  if (!isDbReady()) return res.status(503).json({ error: "Database not connected" });
  try {
    const id = String(req.params.id || "").trim();
    const discrepancy = await ReconciliationDiscrepancy.findOne({ discrepancyId: id }).lean();
    if (!discrepancy) return res.status(404).json({ error: "Discrepancy not found" });
    const auditLogs = await ReconciliationAuditLog.find({ discrepancyId: id }).sort({ timestamp: -1 }).limit(50).lean();
    return res.json(serializeSafe({ discrepancy, auditLogs }));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// POST /api/admin/reconciliation/run
async function triggerRun(req, res) {
  if (!isDbReady()) return res.status(503).json({ error: "Database not connected" });
  try {
    const mode = String(req.body?.mode || "INCREMENTAL").toUpperCase() === "FULL" ? "FULL" : "INCREMENTAL";
    const rawPid = req.body?.propertyId;
    const propertyId = rawPid !== undefined && rawPid !== null && rawPid !== "" ? Number(rawPid) : null;
    if (propertyId !== null && (!Number.isInteger(propertyId) || propertyId < 0)) {
      return res.status(400).json({ error: "propertyId must be a non-negative integer" });
    }
    const dryRun = Boolean(req.body?.dryRun);
    const service = reconciliationJob.getService();

    // Return 202 immediately for non-blocking execution unless caller explicitly asks sync=true
    const waitSync = req.body?.sync === true;
    const runPromise = service.runReconciliation({
      triggerType: "MANUAL",
      mode,
      propertyId,
      initiatedBy: req.actor || "admin",
      dryRun,
    });

    if (waitSync) {
      const result = await runPromise;
      return res.status(200).json(serializeSafe({ accepted: true, run: result }));
    }

    runPromise.catch(() => { /* logged inside service */ });
    return res.status(202).json({
      accepted: true,
      message: "Reconciliation job dispatched",
      mode,
      propertyId,
      dryRun,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// POST /api/admin/reconciliation/sync-now
// One-click owner/admin sync: verify against the blockchain, apply only
// allowlisted DB-only repairs, then re-verify. Never touches on-chain state.
async function syncNow(req, res) {
  if (!isDbReady()) return res.status(503).json({ error: "Database not connected" });
  try {
    const service = reconciliationJob.getService();
    const actor = req.actor || "owner";
    const actorRole = req.actorRole || "owner";

    const first = await service.runReconciliation({
      triggerType: "MANUAL",
      mode: "INCREMENTAL",
      initiatedBy: actor,
    });
    if (first?.status === "SKIPPED_LOCKED") {
      return res.status(409).json({ error: "A sync is already running. Please try again in a moment." });
    }

    const open = await ReconciliationDiscrepancy.find({
      status: { $in: ["DETECTED", "UNDER_REVIEW", "REPAIR_PENDING", "FAILED"] },
      repairable: true,
      severity: { $ne: "INFO" },
    }).lean();

    let repaired = 0;
    for (const d of open) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const r = await service.repairService.applyRepair(d.discrepancyId, {
          dryRun: false,
          actor,
          actorRole,
          reason: "One-click sync from Owner Dashboard",
        });
        if (r.applied && r.verified) repaired++;
      } catch { /* leave as FAILED; surfaced to admins */ }
    }

    const final = repaired > 0
      ? await service.runReconciliation({ triggerType: "MANUAL", mode: "INCREMENTAL", initiatedBy: actor })
      : first;

    const unresolved = await ReconciliationDiscrepancy.countDocuments({
      status: { $in: ["DETECTED", "UNDER_REVIEW", "REPAIR_PENDING", "FAILED"] },
    });
    return res.json(serializeSafe({
      ok: true,
      repaired,
      unresolved,
      status: final?.status,
      synced: unresolved === 0 && ["COMPLETED"].includes(final?.status),
    }));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// POST /api/admin/reconciliation/discrepancies/:id/preview
async function previewRepair(req, res) {
  if (!isDbReady()) return res.status(503).json({ error: "Database not connected" });
  try {
    const id = String(req.params.id || "").trim();
    const service = reconciliationJob.getService();
    const preview = await service.repairService.previewRepair(id, {
      actor: req.actor || "admin",
      actorRole: req.actorRole || "admin",
    });
    return res.json(serializeSafe(preview));
  } catch (err) {
    if (/not found/i.test(err.message)) return res.status(404).json({ error: err.message });
    return res.status(500).json({ error: err.message });
  }
}

// POST /api/admin/reconciliation/discrepancies/:id/repair
async function repairDiscrepancy(req, res) {
  if (!isDbReady()) return res.status(503).json({ error: "Database not connected" });
  try {
    const id = String(req.params.id || "").trim();
    const dryRun = Boolean(req.body?.dryRun);
    const reason = String(req.body?.reason || "Authorized administrator repair").slice(0, 300);
    const service = reconciliationJob.getService();
    const result = await service.repairService.applyRepair(id, {
      dryRun,
      actor: req.actor || "admin",
      actorRole: req.actorRole || "admin",
      reason,
    });
    return res.json(serializeSafe(result));
  } catch (err) {
    if (/not found/i.test(err.message)) return res.status(404).json({ error: err.message });
    return res.status(500).json({ error: err.message });
  }
}

// GET /api/admin/reconciliation/audit-logs
async function listAuditLogs(req, res) {
  if (!isDbReady()) return res.status(503).json({ error: "Database not connected" });
  try {
    const { page, limit, skip } = parsePagination(req.query, 30, 100);
    const filter = {};
    if (req.query.discrepancyId) filter.discrepancyId = String(req.query.discrepancyId).trim();
    if (req.query.action) filter.action = String(req.query.action).toUpperCase().slice(0, 40);

    const [rows, total] = await Promise.all([
      ReconciliationAuditLog.find(filter).sort({ timestamp: -1 }).skip(skip).limit(limit).lean(),
      ReconciliationAuditLog.countDocuments(filter),
    ]);
    return res.json(serializeSafe({ logs: rows, page, limit, total, totalPages: Math.ceil(total / limit) }));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// GET /api/admin/reconciliation/export
async function exportReport(req, res) {
  if (!isDbReady()) return res.status(503).json({ error: "Database not connected" });
  try {
    const format = String(req.query.format || "json").toLowerCase();
    const filter = buildDiscrepancyFilter(req.query);
    const rows = await ReconciliationDiscrepancy.find(filter)
      .sort({ lastDetectedAt: -1 })
      .limit(1000)
      .lean();

    if (format === "csv") {
      const headers = [
        "discrepancyId",
        "runId",
        "entityType",
        "entityId",
        "propertyId",
        "wallet",
        "chainId",
        "blockNumber",
        "unit",
        "expectedValue",
        "actualValue",
        "difference",
        "category",
        "severity",
        "status",
        "repairable",
        "firstDetectedAt",
        "lastDetectedAt",
        "resolvedAt",
      ];
      const lines = [headers.join(",")];
      for (const r of rows) {
        lines.push(headers.map((h) => csvCell(r[h] instanceof Date ? r[h].toISOString() : r[h])).join(","));
      }
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="reconciliation-report-${Date.now()}.csv"`);
      return res.send(lines.join("\n"));
    }

    res.setHeader("Content-Disposition", `attachment; filename="reconciliation-report-${Date.now()}.json"`);
    return res.json(serializeSafe({
      exportedAt: new Date().toISOString(),
      count: rows.length,
      discrepancies: rows,
    }));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

module.exports = {
  getHealth,
  getSummary,
  listRuns,
  listDiscrepancies,
  getDiscrepancyById,
  triggerRun,
  syncNow,
  previewRepair,
  repairDiscrepancy,
  listAuditLogs,
  exportReport,
};
