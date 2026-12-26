const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  detectPropertyDiscrepancies,
  detectPendingDividendMismatch,
} = require("../../services/reconciliation/discrepancy-detector");

const CHAIN_CTX = {
  chainId: 31337,
  latestBlockNumber: 120,
  targetBlockNumber: 108,
  targetBlockHash: "0x" + "a".repeat(64),
  confirmations: 12,
};

function baseChainSnap(overrides = {}) {
  return {
    propertyId: 0,
    engine: "V2",
    tokenAddress: "0x1111111111111111111111111111111111111111",
    rentalAddress: "0x2222222222222222222222222222222222222222",
    marketAddress: "0x3333333333333333333333333333333333333333",
    owner: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    totalSupplyRaw: (100n * 10n ** 18n).toString(),
    ownerBalanceRaw: (70n * 10n ** 18n).toString(),
    pricePerTokenRaw: "100000000",
    epochCount: 1,
    epochsTruncated: false,
    epochs: [{ epochIndex: 0, amountRaw: "1000000000", snapshotTime: 0, timestamp: 1700000000 }],
    accounting: {
      engine: "V2",
      totalDeposited: "1000000000",
      totalClaimed: "300000000",
      unclaimed: "699999990",
      totalDust: "10",
      contractUsdcBalance: "700000000",
      totalEpochDeposited: "1000000000",
    },
    balances: {
      "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa": (70n * 10n ** 18n).toString(),
      "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb": (30n * 10n ** 18n).toString(),
    },
    pendingDividends: {},
    ...overrides,
  };
}

function baseDbSnap(overrides = {}) {
  return {
    propertyId: 0,
    property: {
      propertyId: 0,
      owner: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      totalSupply: 100,
      tokensRemaining: 70,
      totalRentDeposited: 1000,
      epochCount: 1,
    },
    balances: {
      "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa": (70n * 10n ** 18n).toString(),
      "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb": (30n * 10n ** 18n).toString(),
    },
    totalHoldingsRaw: (100n * 10n ** 18n).toString(),
    epochs: [{ epochIndex: 0, amount: 1000, amountRaw: "1000000000", timestamp: 1700000000 }],
    epochByIndex: { 0: { epochIndex: 0, amount: 1000, amountRaw: "1000000000", timestamp: 1700000000 } },
    epochCount: 1,
    totalEpochAmountRaw: "1000000000",
    transactions: [],
    duplicateTxHashes: [],
    totalClaimedRaw: "300000000",
    checkpoints: [{ lastBlock: 108 }],
    derived: {
      totalSupplyRaw: (100n * 10n ** 18n).toString(),
      tokensRemainingRaw: (70n * 10n ** 18n).toString(),
      pricePerTokenRaw: "100000000",
      totalRentDepositedRaw: "1000000000",
    },
    ...overrides,
  };
}

describe("discrepancy-detector", () => {
  it("reports zero discrepancies when chain and DB match exactly", () => {
    const res = detectPropertyDiscrepancies({
      runId: "REC-TEST-1",
      chainContext: CHAIN_CTX,
      chainSnap: baseChainSnap(),
      dbSnap: baseDbSnap(),
      config: { dustToleranceUsdcRaw: "100", dustToleranceTokenRaw: "0", indexerLagThresholdBlocks: 25 },
    });
    assert.equal(res.mismatched, 0);
    assert.equal(res.discrepancies.length, 0);
    assert.ok(res.matched > 0);
  });

  it("detects dividend mismatch (e.g. backend crash after claim)", () => {
    const res = detectPendingDividendMismatch({
      runId: "REC-TEST-2",
      chainContext: CHAIN_CTX,
      propertyId: 0,
      contractAddress: "0x2222222222222222222222222222222222222222",
      wallet: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      chainPendingRaw: "0",
      dbPendingRaw: "5000000000", // 5,000 USDC stale DB record
    });
    assert.equal(res.matched, false);
    assert.equal(res.discrepancy.category, "DIVIDEND_MISMATCH");
    assert.equal(res.discrepancy.expectedValue, "0");
    assert.equal(res.discrepancy.actualValue, "5000000000");
    assert.equal(res.discrepancy.difference, "-5000000000");
    assert.equal(res.discrepancy.repairable, true);
  });

  it("detects ownership mismatch and marks high-risk owner change non-auto-repairable", () => {
    const dbSnap = baseDbSnap();
    dbSnap.property.owner = "0xcccccccccccccccccccccccccccccccccccccccc";
    const res = detectPropertyDiscrepancies({
      runId: "REC-TEST-3",
      chainContext: CHAIN_CTX,
      chainSnap: baseChainSnap(),
      dbSnap,
    });
    const ownerDisc = res.discrepancies.find((d) => d.entityId === "property:0:owner");
    assert.ok(ownerDisc);
    assert.equal(ownerDisc.category, "OWNERSHIP_MISMATCH");
    assert.equal(ownerDisc.severity, "CRITICAL");
    assert.equal(ownerDisc.repairable, false);
  });

  it("detects duplicate Transfer replay when DB holdings exceed totalSupply", () => {
    const dbSnap = baseDbSnap({
      totalHoldingsRaw: (130n * 10n ** 18n).toString(),
    });
    const res = detectPropertyDiscrepancies({
      runId: "REC-TEST-4",
      chainContext: CHAIN_CTX,
      chainSnap: baseChainSnap(),
      dbSnap,
    });
    const sumDisc = res.discrepancies.find((d) => d.entityId === "property:0:holdingsSum");
    assert.ok(sumDisc);
    assert.equal(sumDisc.category, "FINANCIAL_ACCOUNTING_MISMATCH");
    assert.equal(sumDisc.severity, "CRITICAL");
  });

  it("detects missing epoch and duplicate transaction hash", () => {
    const dbSnap = baseDbSnap({
      epochs: [],
      epochByIndex: {},
      epochCount: 0,
      duplicateTxHashes: ["0xdup123"],
    });
    const res = detectPropertyDiscrepancies({
      runId: "REC-TEST-5",
      chainContext: CHAIN_CTX,
      chainSnap: baseChainSnap(),
      dbSnap,
    });
    assert.ok(res.discrepancies.some((d) => d.category === "MISSING_TRANSACTION" && d.entityId === "epoch:0:0"));
    assert.ok(res.discrepancies.some((d) => d.category === "DUPLICATE_TRANSACTION" && d.transactionHash === "0xdup123"));
  });

  it("classifies ordinary indexer lag as INFO instead of financial corruption", () => {
    const dbSnap = baseDbSnap({
      checkpoints: [{ lastBlock: 20 }], // 88 blocks behind target 108 (> threshold 25)
      balances: {
        "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa": (70n * 10n ** 18n).toString(),
        "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb": "0",
      },
    });
    const res = detectPropertyDiscrepancies({
      runId: "REC-TEST-6",
      chainContext: CHAIN_CTX,
      chainSnap: baseChainSnap(),
      dbSnap,
      config: { indexerLagThresholdBlocks: 25 },
    });
    const lagDisc = res.discrepancies.find((d) => d.entityId === "holding:0:0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    assert.ok(lagDisc);
    assert.equal(lagDisc.category, "INDEXER_SYNCHRONIZATION_DELAY");
    assert.equal(lagDisc.severity, "INFO");
    assert.equal(lagDisc.repairable, false);
  });

  it("handles missing property on-chain vs DB", () => {
    const dbSnap = baseDbSnap({ property: null });
    const res = detectPropertyDiscrepancies({
      runId: "REC-TEST-7",
      chainContext: CHAIN_CTX,
      chainSnap: baseChainSnap(),
      dbSnap,
    });
    assert.equal(res.discrepancies.length, 1);
    assert.equal(res.discrepancies[0].category, "MISSING_BLOCKCHAIN_EVENT");
    assert.equal(res.discrepancies[0].repairPolicy, "UPSERT_PROPERTY_SNAPSHOT");
  });
});
