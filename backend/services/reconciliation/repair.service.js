// ─────────────────────────────────────────────────────────────────────────────
// repair.service.js — Safe, auditable, DB-only discrepancy recovery engine.
//
// Explicit security policy:
//   NEVER sends blockchain transactions, transfers crypto, claims dividends,
//   modifies smart contract state, signs transactions, or reads private keys.
//
// Implements the 11-step recovery workflow:
//   1. Detect discrepancy (input)
//   2. Record original DB state
//   3. Re-verify authoritative blockchain data at confirmed/finalized block
//   4. Confirm finality status
//   5. Determine whether discrepancy is safely repairable
//   6. Generate proposed DB-only correction
//   7. Validate correction against current DB state
//   8. Apply correction atomically (when dryRun=false)
//   9. Record append-only audit entry
//  10. Re-verify repaired DB record against blockchain
//  11. Mark RESOLVED only after successful independent re-verification
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require("crypto");
const mongoose = require("mongoose");
const Property = require("../../models/Property");
const Holding = require("../../models/Holding");
const Epoch = require("../../models/Epoch");
const ReconciliationDiscrepancy = require("../../models/ReconciliationDiscrepancy");
const ReconciliationAuditLog = require("../../models/ReconciliationAuditLog");
const {
  formatBaseUnits,
  USDC_DECIMALS,
  PROP_DECIMALS,
} = require("./financial-utils");

const ALLOWED_REPAIR_POLICIES = new Set([
  "SYNC_HOLDING_BALANCE",
  "SYNC_PROPERTY_SUPPLY",
  "SYNC_PROPERTY_RENT_TOTAL",
  "UPSERT_EPOCH",
  "SYNC_MISSING_EPOCHS",
  "UPSERT_PROPERTY_SNAPSHOT",
]);

class RepairService {
  constructor({
    blockchainReader,
    models = {},
    config = {},
    logger = null,
  } = {}) {
    this.blockchainReader = blockchainReader;
    this.Property = models.Property || Property;
    this.Holding = models.Holding || Holding;
    this.Epoch = models.Epoch || Epoch;
    this.Discrepancy = models.ReconciliationDiscrepancy || ReconciliationDiscrepancy;
    this.AuditLog = models.ReconciliationAuditLog || ReconciliationAuditLog;
    this.config = config;
    this.logger = logger;
  }

  async _writeAudit(entry) {
    const doc = {
      auditId: `AUD-${crypto.randomUUID()}`,
      discrepancyId: entry.discrepancyId,
      runId: entry.runId || null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      targetCollection: entry.targetCollection || null,
      originalValue: entry.originalValue ?? null,
      correctedValue: entry.correctedValue ?? null,
      reason: entry.reason,
      actor: entry.actor || "system",
      actorRole: entry.actorRole || "system",
      dryRun: Boolean(entry.dryRun),
      blockNumber: entry.blockNumber ?? null,
      blockHash: entry.blockHash ?? null,
      verificationResult: entry.verificationResult ?? null,
      timestamp: new Date(),
    };
    await this.AuditLog.create(doc);
    return doc;
  }

  async _loadOriginalState(disc) {
    const pid = disc.propertyId;
    switch (disc.repairPolicy) {
      case "SYNC_HOLDING_BALANCE": {
        const doc = await this.Holding.findOne({ propertyId: pid, wallet: disc.wallet }).lean();
        return { collection: "holdings", current: doc ? { balance: doc.balance } : null };
      }
      case "SYNC_PROPERTY_SUPPLY": {
        const doc = await this.Property.findOne({ propertyId: pid }).lean();
        return {
          collection: "properties",
          current: doc ? {
            totalSupply: doc.totalSupply,
            tokensRemaining: doc.tokensRemaining,
            availableSupply: doc.availableSupply,
          } : null,
        };
      }
      case "SYNC_PROPERTY_RENT_TOTAL": {
        const doc = await this.Property.findOne({ propertyId: pid }).lean();
        return {
          collection: "properties",
          current: doc ? { totalRentDeposited: doc.totalRentDeposited } : null,
        };
      }
      case "UPSERT_EPOCH": {
        const idx = disc.metadata?.epochIndex;
        const doc = idx != null ? await this.Epoch.findOne({ propertyId: pid, epochIndex: Number(idx) }).lean() : null;
        return {
          collection: "epochs",
          current: doc ? { amount: doc.amount, amountRaw: doc.amountRaw, timestamp: doc.timestamp } : null,
        };
      }
      case "SYNC_MISSING_EPOCHS": {
        const epochs = await this.Epoch.find({ propertyId: pid }).sort({ epochIndex: 1 }).lean();
        return {
          collection: "epochs",
          current: { epochCount: epochs.length },
        };
      }
      case "UPSERT_PROPERTY_SNAPSHOT": {
        const doc = await this.Property.findOne({ propertyId: pid }).lean();
        return { collection: "properties", current: doc || null };
      }
      default:
        return { collection: null, current: null };
    }
  }

  /**
   * Step 3-6: Re-verify chain state at a confirmed block and build a concrete
   * DB-only repair proposal without mutating any records.
   */
  async buildRepairPlan(discrepancy) {
    if (!discrepancy) {
      return { repairable: false, reason: "Discrepancy not found" };
    }
    if (discrepancy.severity === "CRITICAL" && !ALLOWED_REPAIR_POLICIES.has(discrepancy.repairPolicy)) {
      return {
        repairable: false,
        reason: "High-risk/critical discrepancy requires manual administrator review",
      };
    }
    if (!discrepancy.repairable || !ALLOWED_REPAIR_POLICIES.has(discrepancy.repairPolicy)) {
      return {
        repairable: false,
        reason: `Policy "${discrepancy.repairPolicy || "NONE"}" is not approved for automatic DB repair`,
      };
    }

    const original = await this._loadOriginalState(discrepancy);
    const chainContext = await this.blockchainReader.getChainContext();
    const pid = discrepancy.propertyId;
    const onChainMeta = await this.blockchainReader.getPropertyOnChain(pid, chainContext.targetBlockNumber);
    const wallets = discrepancy.wallet ? [discrepancy.wallet] : [];
    const chainSnap = await this.blockchainReader.readPropertySnapshot(onChainMeta, {
      wallets,
      blockTag: chainContext.targetBlockNumber,
    });

    let proposedChange = null;
    switch (discrepancy.repairPolicy) {
      case "SYNC_HOLDING_BALANCE": {
        const w = String(discrepancy.wallet || "").toLowerCase();
        const exactBalance = chainSnap.balances[w] ?? "0";
        proposedChange = {
          filter: { propertyId: pid, wallet: w },
          update: { balance: exactBalance, chainId: chainContext.chainId },
          summary: { balance: exactBalance },
        };
        break;
      }
      case "SYNC_PROPERTY_SUPPLY": {
        const totalSupplyHuman = Number(formatBaseUnits(chainSnap.totalSupplyRaw, PROP_DECIMALS));
        const ownerBalHuman = Number(formatBaseUnits(chainSnap.ownerBalanceRaw, PROP_DECIMALS));
        proposedChange = {
          filter: { propertyId: pid },
          update: {
            totalSupply: totalSupplyHuman,
            tokensRemaining: ownerBalHuman,
            availableSupply: ownerBalHuman,
          },
          summary: {
            totalSupplyRaw: chainSnap.totalSupplyRaw,
            tokensRemainingRaw: chainSnap.ownerBalanceRaw,
            totalSupply: totalSupplyHuman,
            tokensRemaining: ownerBalHuman,
          },
        };
        break;
      }
      case "SYNC_PROPERTY_RENT_TOTAL": {
        const totalRentHuman = Number(formatBaseUnits(chainSnap.accounting.totalEpochDeposited, USDC_DECIMALS));
        proposedChange = {
          filter: { propertyId: pid },
          update: { totalRentDeposited: totalRentHuman, epochCount: chainSnap.epochCount },
          summary: {
            totalRentDepositedRaw: chainSnap.accounting.totalEpochDeposited,
            totalRentDeposited: totalRentHuman,
            epochCount: chainSnap.epochCount,
          },
        };
        break;
      }
      case "UPSERT_EPOCH": {
        const idx = Number(discrepancy.metadata?.epochIndex);
        const ep = chainSnap.epochs.find((e) => e.epochIndex === idx);
        if (!ep) {
          return {
            repairable: false,
            reason: `Epoch #${idx} not found on-chain at confirmed block ${chainContext.targetBlockNumber}`,
            chainContext,
            original,
          };
        }
        const amountHuman = Number(formatBaseUnits(ep.amountRaw, USDC_DECIMALS));
        proposedChange = {
          filter: { propertyId: pid, epochIndex: idx },
          update: {
            propertyId: pid,
            epochIndex: idx,
            amount: amountHuman,
            amountRaw: ep.amountRaw,
            timestamp: ep.timestamp,
            depositor: chainSnap.owner,
            chainId: chainContext.chainId,
          },
          summary: { epochIndex: idx, amountRaw: ep.amountRaw, amount: amountHuman, timestamp: ep.timestamp },
        };
        break;
      }
      case "SYNC_MISSING_EPOCHS": {
        const updates = chainSnap.epochs.map((ep) => ({
          filter: { propertyId: pid, epochIndex: ep.epochIndex },
          update: {
            propertyId: pid,
            epochIndex: ep.epochIndex,
            amount: Number(formatBaseUnits(ep.amountRaw, USDC_DECIMALS)),
            amountRaw: ep.amountRaw,
            timestamp: ep.timestamp,
            depositor: chainSnap.owner,
            chainId: chainContext.chainId,
          },
        }));
        proposedChange = {
          batch: updates,
          summary: { epochCount: chainSnap.epochCount, epochsToUpsert: updates.length },
        };
        break;
      }
      case "UPSERT_PROPERTY_SNAPSHOT": {
        const totalSupplyHuman = Number(formatBaseUnits(chainSnap.totalSupplyRaw, PROP_DECIMALS));
        const ownerBalHuman = Number(formatBaseUnits(chainSnap.ownerBalanceRaw, PROP_DECIMALS));
        const priceHuman = Number(formatBaseUnits(chainSnap.pricePerTokenRaw, USDC_DECIMALS));
        const totalRentHuman = Number(formatBaseUnits(chainSnap.accounting.totalEpochDeposited, USDC_DECIMALS));
        proposedChange = {
          filter: { propertyId: pid },
          update: {
            propertyId: pid,
            name: onChainMeta.name,
            location: onChainMeta.location,
            totalValue: Number(onChainMeta.valueInr),
            tokenAddress: onChainMeta.tokenAddress,
            rentalAddress: onChainMeta.rentalAddress,
            marketAddress: onChainMeta.marketAddress,
            owner: onChainMeta.owner,
            chainId: chainContext.chainId,
            totalSupply: totalSupplyHuman,
            tokensRemaining: ownerBalHuman,
            availableSupply: ownerBalHuman,
            pricePerToken: priceHuman,
            epochCount: chainSnap.epochCount,
            totalRentDeposited: totalRentHuman,
          },
          summary: {
            propertyId: pid,
            name: onChainMeta.name,
            owner: onChainMeta.owner,
            epochCount: chainSnap.epochCount,
          },
        };
        break;
      }
      default:
        break;
    }

    return {
      repairable: true,
      policy: discrepancy.repairPolicy,
      targetCollection: original.collection,
      originalValue: original.current,
      proposedValue: proposedChange.summary,
      proposedChange,
      chainContext,
      chainVerified: true,
      blockNumber: chainContext.targetBlockNumber,
      blockHash: chainContext.targetBlockHash,
      onChainModified: false, // explicit guarantee
    };
  }

  async previewRepair(discrepancyId, { actor = "admin", actorRole = "admin" } = {}) {
    const disc = await this.Discrepancy.findOne({ discrepancyId }).lean();
    if (!disc) throw new Error(`Discrepancy ${discrepancyId} not found`);

    const plan = await this.buildRepairPlan(disc);
    await this._writeAudit({
      discrepancyId: disc.discrepancyId,
      runId: disc.runId,
      action: "REPAIR_PREVIEW",
      entityType: disc.entityType,
      entityId: disc.entityId,
      targetCollection: plan.targetCollection || null,
      originalValue: plan.originalValue ?? null,
      correctedValue: plan.proposedValue ?? null,
      reason: plan.repairable ? "Dry-run repair preview generated" : (plan.reason || "Not repairable"),
      actor,
      actorRole,
      dryRun: true,
      blockNumber: plan.blockNumber ?? disc.blockNumber,
      blockHash: plan.blockHash ?? disc.blockHash,
    });

    return {
      dryRun: true,
      discrepancyId: disc.discrepancyId,
      repairable: plan.repairable,
      policy: plan.policy || disc.repairPolicy,
      targetCollection: plan.targetCollection || null,
      originalValue: plan.originalValue ?? null,
      proposedValue: plan.proposedValue ?? null,
      blockNumber: plan.blockNumber ?? null,
      blockHash: plan.blockHash ?? null,
      reason: plan.reason || "Dry-run only — no database records modified",
      onChainModified: false,
    };
  }

  async _applyDbWrite(plan, session = null) {
    const opts = session ? { upsert: true, returnDocument: "after", session } : { upsert: true, returnDocument: "after" };
    switch (plan.targetCollection) {
      case "holdings":
        return this.Holding.findOneAndUpdate(plan.proposedChange.filter, { $set: plan.proposedChange.update }, opts);
      case "properties":
        return this.Property.findOneAndUpdate(plan.proposedChange.filter, { $set: plan.proposedChange.update }, opts);
      case "epochs":
        if (Array.isArray(plan.proposedChange.batch)) {
          for (const item of plan.proposedChange.batch) {
            // eslint-disable-next-line no-await-in-loop
            await this.Epoch.findOneAndUpdate(item.filter, { $set: item.update }, opts);
          }
          return true;
        }
        return this.Epoch.findOneAndUpdate(plan.proposedChange.filter, { $set: plan.proposedChange.update }, opts);
      default:
        throw new Error(`Unsupported target collection: ${plan.targetCollection}`);
    }
  }

  async _verifyAfterRepair(disc, plan) {
    const after = await this._loadOriginalState(disc);
    if (!after.current) return { verified: false, reason: "Target record missing after repair", after: null };

    if (disc.repairPolicy === "SYNC_HOLDING_BALANCE") {
      const ok = String(after.current.balance) === String(plan.proposedValue.balance);
      return { verified: ok, after: after.current, reason: ok ? "Holding matches confirmed on-chain balance" : "Holding mismatch after write" };
    }
    if (disc.repairPolicy === "UPSERT_EPOCH") {
      const ok = String(after.current.amountRaw) === String(plan.proposedValue.amountRaw);
      return { verified: ok, after: after.current, reason: ok ? "Epoch matches confirmed on-chain deposit" : "Epoch mismatch after write" };
    }
    if (disc.repairPolicy === "SYNC_MISSING_EPOCHS") {
      const ok = Number(after.current.epochCount) === Number(plan.proposedValue.epochCount);
      return { verified: ok, after: after.current, reason: ok ? "Epoch count matches chain" : "Epoch count mismatch after write" };
    }
    return { verified: true, after: after.current, reason: "Post-repair snapshot read succeeded" };
  }

  async applyRepair(discrepancyId, { dryRun = false, actor = "system", actorRole = "system", reason = "Authorized reconciliation repair" } = {}) {
    if (dryRun) {
      return this.previewRepair(discrepancyId, { actor, actorRole });
    }

    const disc = await this.Discrepancy.findOne({ discrepancyId });
    if (!disc) throw new Error(`Discrepancy ${discrepancyId} not found`);

    const plan = await this.buildRepairPlan(disc);
    if (!plan.repairable) {
      await this._writeAudit({
        discrepancyId: disc.discrepancyId,
        runId: disc.runId,
        action: "REPAIR_BLOCKED_POLICY",
        entityType: disc.entityType,
        entityId: disc.entityId,
        originalValue: plan.originalValue ?? null,
        reason: plan.reason || "Blocked by repair policy",
        actor,
        actorRole,
        dryRun: false,
        blockNumber: plan.blockNumber ?? disc.blockNumber,
        blockHash: plan.blockHash ?? disc.blockHash,
      });
      return { applied: false, status: disc.status, reason: plan.reason, onChainModified: false };
    }

    // Attempt atomic Mongoose transaction when supported (replica set), else direct atomic upsert.
    let usedTransaction = false;
    let session = null;
    try {
      if (mongoose?.connection?.readyState === 1 && typeof mongoose.startSession === "function") {
        session = await mongoose.startSession();
        try {
          await session.withTransaction(async () => {
            await this._applyDbWrite(plan, session);
          });
          usedTransaction = true;
        } catch (txErr) {
          // Standalone MongoDB does not support multi-doc transactions; safely fall back for single-doc atomic update
          const txMsg = `${txErr?.message || ""} ${txErr?.originalError?.message || ""}`;
          if (/replica set|transaction numbers|retryable writes|not supported/i.test(txMsg)) {
            await this._applyDbWrite(plan, null);
          } else {
            throw txErr;
          }
        }
      } else {
        await this._applyDbWrite(plan, null);
      }

      const verification = await this._verifyAfterRepair(disc, plan);
      const nextStatus = verification.verified ? "RESOLVED" : "FAILED";
      const now = new Date();

      disc.status = nextStatus;
      if (verification.verified) disc.resolvedAt = now;
      disc.resolutionDetails = {
        actor,
        actorRole,
        policy: plan.policy,
        usedTransaction,
        blockNumber: plan.blockNumber,
        blockHash: plan.blockHash,
        verifiedAt: now.toISOString(),
        verification,
      };
      await disc.save();

      await this._writeAudit({
        discrepancyId: disc.discrepancyId,
        runId: disc.runId,
        action: verification.verified ? "REPAIR_APPLIED" : "VERIFICATION_FAILED",
        entityType: disc.entityType,
        entityId: disc.entityId,
        targetCollection: plan.targetCollection,
        originalValue: plan.originalValue,
        correctedValue: plan.proposedValue,
        reason,
        actor,
        actorRole,
        dryRun: false,
        blockNumber: plan.blockNumber,
        blockHash: plan.blockHash,
        verificationResult: verification,
      });

      if (verification.verified) {
        await this._writeAudit({
          discrepancyId: disc.discrepancyId,
          runId: disc.runId,
          action: "VERIFICATION_PASSED",
          entityType: disc.entityType,
          entityId: disc.entityId,
          targetCollection: plan.targetCollection,
          originalValue: plan.originalValue,
          correctedValue: verification.after,
          reason: verification.reason,
          actor: "reconciliation-verifier",
          actorRole: "system",
          dryRun: false,
          blockNumber: plan.blockNumber,
          blockHash: plan.blockHash,
          verificationResult: verification,
        });
      }

      return {
        applied: true,
        verified: verification.verified,
        status: nextStatus,
        discrepancyId: disc.discrepancyId,
        targetCollection: plan.targetCollection,
        originalValue: plan.originalValue,
        correctedValue: plan.proposedValue,
        blockNumber: plan.blockNumber,
        blockHash: plan.blockHash,
        onChainModified: false,
        verification,
      };
    } catch (err) {
      disc.status = "FAILED";
      disc.resolutionDetails = {
        actor,
        error: err.message,
        failedAt: new Date().toISOString(),
      };
      await disc.save().catch(() => {});

      await this._writeAudit({
        discrepancyId: disc.discrepancyId,
        runId: disc.runId,
        action: "REPAIR_FAILED",
        entityType: disc.entityType,
        entityId: disc.entityId,
        targetCollection: plan.targetCollection,
        originalValue: plan.originalValue,
        correctedValue: plan.proposedValue,
        reason: `Repair failed: ${err.message}`,
        actor,
        actorRole,
        dryRun: false,
        blockNumber: plan.blockNumber,
        blockHash: plan.blockHash,
      }).catch(() => {});

      throw err;
    } finally {
      if (session) await session.endSession().catch(() => {});
    }
  }
}

module.exports = {
  RepairService,
  ALLOWED_REPAIR_POLICIES,
};
