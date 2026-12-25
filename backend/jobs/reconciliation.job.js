// ─────────────────────────────────────────────────────────────────────────────
// reconciliation.job.js — Configurable background scheduler for the
// Automated Financial Reconciliation Engine.
//
// Default interval: 5 minutes (RECONCILIATION_INTERVAL_MS=300000).
// Supports startup recovery check, overlap prevention, and graceful shutdown.
// ─────────────────────────────────────────────────────────────────────────────

const mongoose = require("mongoose");
const logger = require("../logger");
const { loadReconciliationConfig } = require("../config/reconciliation");
const { ReconciliationService } = require("../services/reconciliation/reconciliation.service");

class ReconciliationJob {
  constructor() {
    this.config = loadReconciliationConfig();
    this.service = null;
    this.timer = null;
    this.startupTimer = null;
    this.running = false;
    this.nextRunAt = null;
    this.lastRunAt = null;
    this.lastRunStatus = null;
  }

  getService() {
    if (!this.service) {
      this.config = loadReconciliationConfig();
      this.service = new ReconciliationService({ config: this.config, logger });
    }
    return this.service;
  }

  getScheduleStatus() {
    return {
      enabled: this.config.enabled,
      intervalMs: this.config.intervalMs,
      autoRepair: this.config.autoRepair,
      confirmations: this.config.confirmations,
      running: this.running,
      nextRunAt: this.nextRunAt ? this.nextRunAt.toISOString() : null,
      lastRunAt: this.lastRunAt ? this.lastRunAt.toISOString() : null,
      lastRunStatus: this.lastRunStatus,
    };
  }

  async _executeTick(triggerType) {
    if (this.running) {
      logger.debug({ triggerType }, "reconciliation job: previous tick still active, skipping");
      return;
    }
    if (mongoose.connection.readyState !== 1) {
      logger.debug({ triggerType }, "reconciliation job: MongoDB not connected, skipping tick");
      return;
    }
    this.running = true;
    try {
      const run = await this.getService().runReconciliation({
        triggerType,
        mode: "INCREMENTAL",
        initiatedBy: "scheduler",
      });
      this.lastRunAt = new Date();
      this.lastRunStatus = run?.status || "UNKNOWN";
    } catch (err) {
      this.lastRunStatus = "FAILED";
      logger.error({ err: err.message, triggerType }, "reconciliation job: tick error");
    } finally {
      this.running = false;
    }
  }

  start() {
    if (this.timer || this.startupTimer) return;
    this.config = loadReconciliationConfig();
    if (!this.config.valid) {
      logger.error({ errors: this.config.validationErrors }, "reconciliation job: invalid configuration — scheduler not started");
      return;
    }
    if (!this.config.enabled) {
      logger.info("reconciliation job: disabled (set RECONCILIATION_ENABLED=true to enable)");
      return;
    }

    logger.info(
      {
        intervalMs: this.config.intervalMs,
        autoRepair: this.config.autoRepair,
        confirmations: this.config.confirmations,
        batchSize: this.config.batchSize,
      },
      "reconciliation job: starting scheduler"
    );

    // Startup recovery check after short delay
    this.nextRunAt = new Date(Date.now() + this.config.startupCheckDelayMs);
    this.startupTimer = setTimeout(async () => {
      this.startupTimer = null;
      await this._executeTick("STARTUP");
      this._scheduleNext();
    }, this.config.startupCheckDelayMs);
  }

  _scheduleNext() {
    if (!this.config.enabled) return;
    this.nextRunAt = new Date(Date.now() + this.config.intervalMs);
    this.timer = setTimeout(async () => {
      this.timer = null;
      await this._executeTick("SCHEDULED");
      this._scheduleNext();
    }, this.config.intervalMs);
  }

  stop() {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.nextRunAt = null;
    logger.info("reconciliation job: stopped");
  }
}

module.exports = new ReconciliationJob();
module.exports.ReconciliationJob = ReconciliationJob;
