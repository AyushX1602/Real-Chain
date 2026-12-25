// ─────────────────────────────────────────────────────────────────────────────
// database-reader.js — MongoDB read adapter for the reconciliation engine.
//
// Returns exact string representations (never floating-point sums) so the
// pure comparison engine can perform BigInt-exact verification.
// ─────────────────────────────────────────────────────────────────────────────

const Property = require("../../models/Property");
const Holding = require("../../models/Holding");
const Epoch = require("../../models/Epoch");
const Transaction = require("../../models/Transaction");
const IndexerCheckpoint = require("../../models/IndexerCheckpoint");
const { humanNumberToBaseUnits, USDC_DECIMALS, PROP_DECIMALS } = require("./financial-utils");

class DatabaseReader {
  constructor({ models = {} } = {}) {
    this.Property = models.Property || Property;
    this.Holding = models.Holding || Holding;
    this.Epoch = models.Epoch || Epoch;
    this.Transaction = models.Transaction || Transaction;
    this.IndexerCheckpoint = models.IndexerCheckpoint || IndexerCheckpoint;
    this.metrics = { dbOps: 0 };
  }

  resetMetrics() {
    this.metrics = { dbOps: 0 };
  }

  async listProperties({ chainId = null, propertyId = null, skip = 0, limit = 100 } = {}) {
    this.metrics.dbOps++;
    const filter = {};
    if (chainId != null) filter.chainId = Number(chainId);
    if (propertyId != null) filter.propertyId = Number(propertyId);
    return this.Property.find(filter)
      .sort({ propertyId: 1 })
      .skip(skip)
      .limit(limit)
      .lean();
  }

  async countProperties({ chainId = null, propertyId = null } = {}) {
    this.metrics.dbOps++;
    const filter = {};
    if (chainId != null) filter.chainId = Number(chainId);
    if (propertyId != null) filter.propertyId = Number(propertyId);
    return this.Property.countDocuments(filter);
  }

  async readPropertySnapshot(propertyId, { chainId = null } = {}) {
    this.metrics.dbOps += 4;
    const pid = Number(propertyId);
    const [property, holdings, epochs, transactions] = await Promise.all([
      this.Property.findOne({ propertyId: pid }).lean(),
      this.Holding.find({ propertyId: pid }).lean(),
      this.Epoch.find({ propertyId: pid }).sort({ epochIndex: 1 }).lean(),
      this.Transaction.find({ propertyId: pid, orphaned: { $ne: true } }).lean(),
    ]);

    // Checkpoints for indexer lag calculation
    let checkpoints = [];
    if (property && chainId != null) {
      this.metrics.dbOps++;
      checkpoints = await this.IndexerCheckpoint.find({
        chainId: Number(chainId),
        contractAddress: {
          $in: [
            String(property.tokenAddress || "").toLowerCase(),
            String(property.rentalAddress || "").toLowerCase(),
            String(property.marketAddress || "").toLowerCase(),
          ].filter(Boolean),
        },
      }).lean();
    }

    // Aggregate exact raw sums in BigInt (never floating-point)
    let totalEpochAmountRaw = 0n;
    const epochByIndex = {};
    for (const e of epochs) {
      const amtRaw = e.amountRaw != null && /^\d+$/.test(String(e.amountRaw))
        ? BigInt(e.amountRaw)
        : humanNumberToBaseUnits(e.amount || 0, USDC_DECIMALS);
      totalEpochAmountRaw += amtRaw;
      epochByIndex[Number(e.epochIndex)] = {
        ...e,
        amountRaw: amtRaw.toString(),
      };
    }

    let totalClaimedRaw = 0n;
    let totalDepositedTxRaw = 0n;
    const seenTxHashes = new Map();
    const duplicateTxHashes = [];
    for (const tx of transactions) {
      const hash = String(tx.txHash || "").toLowerCase();
      if (seenTxHashes.has(hash)) {
        duplicateTxHashes.push(hash);
      } else {
        seenTxHashes.set(hash, tx);
      }
      if (tx.status !== "confirmed") continue;
      if (tx.type === "claim") {
        totalClaimedRaw += tx.amountRaw && /^\d+$/.test(String(tx.amountRaw))
          ? BigInt(tx.amountRaw)
          : humanNumberToBaseUnits(tx.amount || 0, USDC_DECIMALS);
      } else if (tx.type === "deposit") {
        totalDepositedTxRaw += tx.amountRaw && /^\d+$/.test(String(tx.amountRaw))
          ? BigInt(tx.amountRaw)
          : humanNumberToBaseUnits(tx.amount || 0, USDC_DECIMALS);
      }
    }

    const balances = {};
    let totalHoldingsRaw = 0n;
    for (const h of holdings) {
      const w = String(h.wallet || "").toLowerCase();
      const bal = /^\d+$/.test(String(h.balance || "0")) ? BigInt(h.balance) : 0n;
      balances[w] = bal.toString();
      totalHoldingsRaw += bal;
    }

    const propTotalSupplyRaw = property?.totalSupply != null
      ? humanNumberToBaseUnits(property.totalSupply, PROP_DECIMALS).toString()
      : null;
    const propTokensRemainingRaw = property?.tokensRemaining != null
      ? humanNumberToBaseUnits(property.tokensRemaining, PROP_DECIMALS).toString()
      : null;
    const propPricePerTokenRaw = property?.pricePerToken != null
      ? humanNumberToBaseUnits(property.pricePerToken, USDC_DECIMALS).toString()
      : null;
    const propTotalRentRaw = property?.totalRentDeposited != null
      ? humanNumberToBaseUnits(property.totalRentDeposited, USDC_DECIMALS).toString()
      : null;

    return {
      property,
      propertyId: pid,
      holdings,
      balances,
      totalHoldingsRaw: totalHoldingsRaw.toString(),
      epochs,
      epochByIndex,
      epochCount: epochs.length,
      totalEpochAmountRaw: totalEpochAmountRaw.toString(),
      transactions,
      duplicateTxHashes,
      totalClaimedRaw: totalClaimedRaw.toString(),
      totalDepositedTxRaw: totalDepositedTxRaw.toString(),
      checkpoints,
      derived: {
        totalSupplyRaw: propTotalSupplyRaw,
        tokensRemainingRaw: propTokensRemainingRaw,
        pricePerTokenRaw: propPricePerTokenRaw,
        totalRentDepositedRaw: propTotalRentRaw,
      },
    };
  }

  async getCheckpoints(chainId) {
    this.metrics.dbOps++;
    return this.IndexerCheckpoint.find({ chainId: Number(chainId) }).lean();
  }
}

module.exports = { DatabaseReader };
