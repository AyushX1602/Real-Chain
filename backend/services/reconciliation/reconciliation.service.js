// ─────────────────────────────────────────────────────────────────────────────
// reconciliation.service.js — Main orchestrator for Real-Chain Automated
// Financial Reconciliation Engine.
//
// Responsibilities:
//   - Acquire/release MongoDB distributed lease lock (multi-instance safe)
//   - Pin a confirmed target block (latest - confirmations)
//   - Verify canonical block hash against checkpoints (reorg detection)
//   - Process properties in configurable bounded batches
//   - Distinguish RPC/DB failures from real financial discrepancies
//   - Deduplicate unresolved discrepancies via deterministic fingerprint
//   - Trigger RepairService only when autoRepair=true AND policy approves
//   - Collect structured metrics & emit Pino logs
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require("crypto");
const os = require("os");
const defaultLogger = require("../../logger");
const { loadReconciliationConfig } = require("../../config/reconciliation");
const ReconciliationRun = require("../../models/ReconciliationRun");
const ReconciliationDiscrepancy = require("../../models/ReconciliationDiscrepancy");
const ReconciliationAuditLog = require("../../models/ReconciliationAuditLog");
const ReconciliationLock = require("../../models/ReconciliationLock");
const { BlockchainReader, withTimeout } = require("./blockchain-reader");
const { DatabaseReader } = require("./database-reader");
const { detectPropertyDiscrepancies, makeDiscrepancy } = require("./discrepancy-detector");
const { RepairService } = require("./repair.service");
const { computeConsistencyPercent } = require("./financial-utils");

class ReconciliationService {
  constructor({
    config = null,
    blockchainReader = null,
    databaseReader = null,
    repairService = null,
    models = {},
    lockProvider = null,
    logger = defaultLogger,
  } = {}) {
    this.config = config || loadReconciliationConfig();
    this.logger = logger;
    this.blockchainReader = blockchainReader || new BlockchainReader({
      timeoutMs: this.config.rpcTimeoutMs,
      maxRetries: this.config.maxRetries,
      retryBaseDelayMs: this.config.retryBaseDelayMs,
      confirmations: this.config.confirmations,
      logger: this.logger,
    });
    this.databaseReader = databaseReader || new DatabaseReader({ models });
    this.Run = models.ReconciliationRun || ReconciliationRun;
    this.Discrepancy = models.ReconciliationDiscrepancy || ReconciliationDiscrepancy;
    this.AuditLog = models.ReconciliationAuditLog || ReconciliationAuditLog;
    this.lockProvider = lockProvider || {
      acquire: ReconciliationLock.acquireLock,
      release: ReconciliationLock.releaseLock,
    };
    this.repairService = repairService || new RepairService({
      blockchainReader: this.blockchainReader,
      models,
      config: this.config,
      logger: this.logger,
    });
    this.instanceId = `${os.hostname()}:${process.pid}`;
  }

  /**
   * Detect chain reorganization by comparing stored IndexerCheckpoint block hashes
   * against the current canonical chain headers.
   */
  async detectReorganization(chainContext) {
    const checkpoints = await this.databaseReader.getCheckpoints(chainContext.chainId);
    const withHashes = checkpoints.filter((c) => c.lastBlockHash && Number(c.lastBlock) <= chainContext.latestBlockNumber);
    if (!withHashes.length) return { detected: false, orphanedCheckpoints: [], exceedsMaxDepth: false };

    const orphanedCheckpoints = [];
    let maxDepth = 0;
    const checkedBlocks = new Map();

    for (const cp of withHashes) {
      const bn = Number(cp.lastBlock);
      let header;
      if (checkedBlocks.has(bn)) {
        header = checkedBlocks.get(bn);
      } else {
        // eslint-disable-next-line no-await-in-loop
        header = await this.blockchainReader.getBlockHeader(bn);
        checkedBlocks.set(bn, header);
      }
      if (!header || !header.hash || header.hash.toLowerCase() !== String(cp.lastBlockHash).toLowerCase()) {
        const depth = Math.max(0, chainContext.latestBlockNumber - bn);
        if (depth > maxDepth) maxDepth = depth;
        orphanedCheckpoints.push({
          contractAddress: cp.contractAddress,
          eventName: cp.eventName,
          blockNumber: bn,
          storedHash: cp.lastBlockHash,
          canonicalHash: header?.hash || null,
          depth,
        });
      }
    }

    return {
      detected: orphanedCheckpoints.length > 0,
      orphanedCheckpoints,
      maxDepth,
      exceedsMaxDepth: maxDepth > this.config.maxReorgDepth,
    };
  }

  /**
   * Persist discrepancy with fingerprint-based deduplication so repeated runs
   * increment `occurrenceCount` instead of creating duplicate unresolved rows.
   */
  async _upsertDiscrepancy(disc) {
    const now = new Date();
    const existing = await this.Discrepancy.findOne({
      fingerprint: disc.fingerprint,
      status: { $in: ["DETECTED", "UNDER_REVIEW", "REPAIR_PENDING", "FAILED"] },
    });
    if (existing) {
      existing.lastDetectedAt = now;
      existing.occurrenceCount = Number(existing.occurrenceCount || 1) + 1;
      existing.runId = disc.runId;
      existing.expectedValue = disc.expectedValue;
      existing.actualValue = disc.actualValue;
      existing.difference = disc.difference;
      existing.blockNumber = disc.blockNumber;
      existing.blockHash = disc.blockHash;
      await existing.save();
      return { doc: existing, created: false };
    }
    const created = await this.Discrepancy.create({
      ...disc,
      firstDetectedAt: now,
      lastDetectedAt: now,
      occurrenceCount: 1,
    });
    return { doc: created, created: true };
  }

  async runReconciliation({
    triggerType = "MANUAL",
    mode = "INCREMENTAL",
    propertyId = null,
    initiatedBy = "system",
    dryRun = false,
  } = {}) {
    const runId = `REC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const lockKey = propertyId != null ? `reconciliation:property:${propertyId}` : "reconciliation:global";
    const ownerId = `${this.instanceId}:${runId}`;
    const startedAt = new Date();

    const { acquired } = await this.lockProvider.acquire(lockKey, ownerId, this.config.lockTtlMs, runId);
    if (!acquired) {
      this.logger.warn({ lockKey, triggerType, runId }, "reconciliation: skipped — lock held by another worker");
      const skippedRun = await this.Run.create({
        runId,
        triggerType,
        mode,
        status: "SKIPPED_LOCKED",
        initiatedBy,
        scope: { propertyId },
        startedAt,
        completedAt: new Date(),
        durationMs: Date.now() - startedAt.getTime(),
        errorDetails: `Lock "${lockKey}" is currently held by another reconciliation job`,
      });
      return skippedRun.toObject ? skippedRun.toObject() : skippedRun;
    }

    this.blockchainReader.resetMetrics();
    this.databaseReader.resetMetrics();

    const runDoc = await this.Run.create({
      runId,
      triggerType,
      mode,
      status: "RUNNING",
      initiatedBy,
      scope: { propertyId },
      startedAt,
      confirmations: this.config.confirmations,
    });

    this.logger.info({ runId, triggerType, mode, propertyId, dryRun }, "reconciliation: run started");

    try {
      const result = await withTimeout(
        this._executeRun({ runDoc, mode, propertyId, dryRun, initiatedBy }),
        this.config.jobTimeoutMs,
        `Reconciliation run ${runId}`
      );
      return result;
    } catch (err) {
      const completedAt = new Date();
      runDoc.status = "FAILED";
      runDoc.completedAt = completedAt;
      runDoc.durationMs = completedAt.getTime() - startedAt.getTime();
      runDoc.errorDetails = err.message;
      runDoc.metrics = {
        rpcCalls: this.blockchainReader.metrics.rpcCalls,
        rpcFailures: this.blockchainReader.metrics.rpcFailures,
        dbOps: this.databaseReader.metrics.dbOps,
        peakMemoryBytes: process.memoryUsage().rss,
      };
      await runDoc.save();

      this.logger.error({ runId, err: err.message }, "reconciliation: run failed");
      return runDoc.toObject ? runDoc.toObject() : runDoc;
    } finally {
      await this.lockProvider.release(lockKey, ownerId).catch((e) => {
        this.logger.warn({ lockKey, err: e.message }, "reconciliation: lock release warning");
      });
    }
  }

  async _executeRun({ runDoc, propertyId, dryRun, initiatedBy }) {
    const runId = runDoc.runId;
    const startedAt = runDoc.startedAt;

    let chainContext;
    try {
      chainContext = await this.blockchainReader.getChainContext(this.config.confirmations);
    } catch (rpcErr) {
      // Never fabricate zero balances when RPC fails — record infrastructure failure.
      const disc = makeDiscrepancy({
        runId,
        chainId: null,
        contractAddress: this.blockchainReader.factoryAddress,
        entityType: "SYSTEM",
        entityId: "rpc:provider",
        category: "RPC_VERIFICATION_FAILURE",
        severity: "CRITICAL",
        repairable: false,
        description: `RPC verification failed: ${rpcErr.message}`,
      });
      await this._upsertDiscrepancy(disc);
      const completedAt = new Date();
      runDoc.status = "DEGRADED";
      runDoc.completedAt = completedAt;
      runDoc.durationMs = completedAt.getTime() - startedAt.getTime();
      runDoc.unverifiedRecords = 1;
      runDoc.failedRecords = 1;
      runDoc.errorDetails = rpcErr.message;
      runDoc.metrics = {
        rpcCalls: this.blockchainReader.metrics.rpcCalls,
        rpcFailures: this.blockchainReader.metrics.rpcFailures,
        dbOps: this.databaseReader.metrics.dbOps,
        peakMemoryBytes: process.memoryUsage().rss,
      };
      await runDoc.save();
      return runDoc.toObject ? runDoc.toObject() : runDoc;
    }

    runDoc.chainId = chainContext.chainId;
    runDoc.latestBlockNumber = chainContext.latestBlockNumber;
    runDoc.targetBlockNumber = chainContext.targetBlockNumber;
    runDoc.targetBlockHash = chainContext.targetBlockHash;

    // Canonical chain / reorganization check
    const reorg = await this.detectReorganization(chainContext);
    let haltAutoRepairForReorg = false;
    if (reorg.detected) {
      runDoc.reorgDetected = true;
      runDoc.reorgDetails = reorg;
      haltAutoRepairForReorg = reorg.exceedsMaxDepth;
      this.logger.error({ runId, reorg }, "reconciliation: blockchain reorganization detected");
      await this._upsertDiscrepancy(makeDiscrepancy({
        runId,
        chainId: chainContext.chainId,
        contractAddress: this.blockchainReader.factoryAddress,
        entityType: "INDEXER_CHECKPOINT",
        entityId: `reorg:${chainContext.chainId}`,
        blockNumber: chainContext.targetBlockNumber,
        blockHash: chainContext.targetBlockHash,
        category: "BLOCKCHAIN_REORGANIZATION",
        severity: "CRITICAL",
        repairable: false,
        repairPolicy: haltAutoRepairForReorg ? "HALT_REPAIR_EXCEEDS_MAX_DEPTH" : "REBUILD_AFFECTED_PROJECTIONS",
        description: `Detected ${reorg.orphanedCheckpoints.length} orphaned checkpoint(s), max depth ${reorg.maxDepth} blocks`,
        metadata: reorg,
      }));
    }

    // Determine properties to reconcile (DB + on-chain factory discovery)
    const propertyIds = [];
    if (propertyId != null) {
      propertyIds.push(Number(propertyId));
    } else {
      const dbProps = await this.databaseReader.listProperties({
        chainId: chainContext.chainId,
        limit: this.config.batchSize,
      });
      const seen = new Set(dbProps.map((p) => Number(p.propertyId)));
      try {
        const onChainCount = await this.blockchainReader.getPropertyCount(chainContext.targetBlockNumber);
        const cap = Math.min(onChainCount, this.config.batchSize);
        for (let i = 0; i < cap; i++) seen.add(i);
      } catch (e) {
        this.logger.warn({ runId, err: e.message }, "reconciliation: factory count read failed; using DB properties only");
      }
      for (const id of Array.from(seen).sort((a, b) => a - b)) {
        propertyIds.push(id);
      }
    }

    let totalChecked = 0;
    let totalMatched = 0;
    let totalMismatched = 0;
    let totalSkipped = 0;
    let totalUnverified = 0;
    let totalFailed = 0;
    let totalRepaired = 0;
    let maxLag = null;
    const allDiscrepancies = [];

    for (const pid of propertyIds) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const dbSnap = await this.databaseReader.readPropertySnapshot(pid, { chainId: chainContext.chainId });
        const wallets = Object.keys(dbSnap.balances || {});
        // eslint-disable-next-line no-await-in-loop
        const onChainMeta = await this.blockchainReader.getPropertyOnChain(pid, chainContext.targetBlockNumber);
        // eslint-disable-next-line no-await-in-loop
        const chainSnap = await this.blockchainReader.readPropertySnapshot(onChainMeta, {
          wallets,
          blockTag: chainContext.targetBlockNumber,
        });

        const detected = detectPropertyDiscrepancies({
          runId,
          chainContext,
          chainSnap,
          dbSnap,
          config: this.config,
        });

        totalChecked += detected.checked;
        totalMatched += detected.matched;
        totalMismatched += detected.mismatched;
        totalSkipped += detected.skipped;
        totalUnverified += detected.unverified;
        if (detected.indexerLagBlocks != null) {
          maxLag = maxLag == null ? detected.indexerLagBlocks : Math.max(maxLag, detected.indexerLagBlocks);
        }

        for (const d of detected.discrepancies) {
          // eslint-disable-next-line no-await-in-loop
          const { doc: persisted } = await this._upsertDiscrepancy(d);
          allDiscrepancies.push(persisted);

          // Automatic repair ONLY when explicitly enabled, not dry-run, and no deep reorg halt
          if (
            this.config.autoRepair &&
            !dryRun &&
            !haltAutoRepairForReorg &&
            persisted.repairable &&
            persisted.severity !== "INFO"
          ) {
            try {
              // eslint-disable-next-line no-await-in-loop
              const rep = await this.repairService.applyRepair(persisted.discrepancyId, {
                dryRun: false,
                actor: initiatedBy || "auto-reconciliation",
                actorRole: "system",
                reason: "Automatic reconciliation repair (RECONCILIATION_AUTO_REPAIR=true)",
              });
              if (rep.applied && rep.verified) {
                totalRepaired++;
              }
            } catch (repErr) {
              totalFailed++;
              this.logger.error({ runId, discrepancyId: persisted.discrepancyId, err: repErr.message }, "reconciliation: auto-repair failed");
            }
          }
        }
      } catch (propErr) {
        totalFailed++;
        totalUnverified++;
        this.logger.warn({ runId, propertyId: pid, err: propErr.message }, "reconciliation: property verification failed");
        // eslint-disable-next-line no-await-in-loop
        await this._upsertDiscrepancy(makeDiscrepancy({
          runId,
          chainId: chainContext.chainId,
          contractAddress: this.blockchainReader.factoryAddress,
          entityType: "PROPERTY",
          entityId: `property:${pid}`,
          propertyId: pid,
          blockNumber: chainContext.targetBlockNumber,
          blockHash: chainContext.targetBlockHash,
          category: propErr.name === "RpcError" ? "RPC_VERIFICATION_FAILURE" : "DATABASE_VERIFICATION_FAILURE",
          severity: "HIGH",
          repairable: false,
          description: `Verification failed for property #${pid}: ${propErr.message}`,
        }));
      }
    }

    const completedAt = new Date();
    const unresolvedCount = Math.max(0, totalMismatched - totalRepaired);
    runDoc.completedAt = completedAt;
    runDoc.durationMs = completedAt.getTime() - startedAt.getTime();
    runDoc.indexerLagBlocks = maxLag;
    runDoc.totalRecordsChecked = totalChecked;
    runDoc.matchedRecords = totalMatched;
    runDoc.mismatchedRecords = totalMismatched;
    runDoc.unresolvedRecords = unresolvedCount;
    runDoc.repairedRecords = totalRepaired;
    runDoc.skippedRecords = totalSkipped;
    runDoc.unverifiedRecords = totalUnverified;
    runDoc.failedRecords = totalFailed;
    runDoc.metrics = {
      rpcCalls: this.blockchainReader.metrics.rpcCalls,
      rpcFailures: this.blockchainReader.metrics.rpcFailures,
      dbOps: this.databaseReader.metrics.dbOps,
      peakMemoryBytes: process.memoryUsage().rss,
    };

    if (totalFailed > 0 || totalUnverified > 0 || reorg.detected) {
      runDoc.status = "DEGRADED";
    } else if (unresolvedCount > 0) {
      runDoc.status = "COMPLETED_WITH_DISCREPANCIES";
    } else {
      runDoc.status = "COMPLETED";
    }

    await runDoc.save();
    this.logger.info(
      {
        runId,
        status: runDoc.status,
        durationMs: runDoc.durationMs,
        checked: totalChecked,
        matched: totalMatched,
        mismatched: totalMismatched,
        repaired: totalRepaired,
        unverified: totalUnverified,
        consistencyPct: computeConsistencyPercent({ matchedRecords: totalMatched, mismatchedRecords: totalMismatched }),
      },
      "reconciliation: run completed"
    );

    return runDoc.toObject ? runDoc.toObject() : runDoc;
  }
}

module.exports = { ReconciliationService };
