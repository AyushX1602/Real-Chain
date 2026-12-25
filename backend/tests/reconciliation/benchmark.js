// Reproducible local performance benchmark for the reconciliation engine.
// Usage: node tests/reconciliation/benchmark.js

const { ReconciliationService } = require("../../services/reconciliation/reconciliation.service");
const { loadReconciliationConfig } = require("../../config/reconciliation");
const { createInMemoryEnv } = require("./in-memory-models");

const SILENT_LOGGER = { info() {}, warn() {}, error() {}, debug() {} };

async function runBenchmark(propertyCount = 50, holdersPerProperty = 10) {
  const { models, lockProvider } = createInMemoryEnv();
  const owner = "0x" + "a".repeat(40);

  for (let p = 0; p < propertyCount; p++) {
    await models.Property.create({
      propertyId: p,
      name: `Property ${p}`,
      location: "Benchmark City",
      tokenAddress: `0x${(p + 100).toString(16).padStart(40, "0")}`,
      rentalAddress: `0x${(p + 200).toString(16).padStart(40, "0")}`,
      marketAddress: `0x${(p + 300).toString(16).padStart(40, "0")}`,
      owner,
      chainId: 31337,
      totalSupply: 100,
      tokensRemaining: 50,
      totalRentDeposited: 1000,
      epochCount: 1,
    });
    for (let h = 0; h < holdersPerProperty; h++) {
      const wallet = `0x${(p * 1000 + h + 1).toString(16).padStart(40, "0")}`;
      await models.Holding.create({
        propertyId: p,
        wallet,
        balance: (10n * 10n ** 18n).toString(),
        chainId: 31337,
      });
    }
    await models.Epoch.create({
      propertyId: p,
      epochIndex: 0,
      amount: 1000,
      amountRaw: "1000000000",
      timestamp: 1700000000,
      chainId: 31337,
    });
  }

  const fakeChainReader = {
    factoryAddress: "0xfactory",
    metrics: { rpcCalls: 0, rpcFailures: 0, retries: 0 },
    resetMetrics() { this.metrics = { rpcCalls: 0, rpcFailures: 0, retries: 0 }; },
    async getChainContext() {
      this.metrics.rpcCalls++;
      return { chainId: 31337, latestBlockNumber: 120, confirmations: 12, targetBlockNumber: 108, targetBlockHash: "0x" + "1".repeat(64) };
    },
    async getBlockHeader(bn) { this.metrics.rpcCalls++; return { number: bn, hash: "0x" + "1".repeat(64) }; },
    async getPropertyCount() { this.metrics.rpcCalls++; return propertyCount; },
    async getPropertyOnChain(pid) {
      this.metrics.rpcCalls++;
      return {
        propertyId: pid,
        name: `Property ${pid}`,
        location: "Benchmark City",
        valueInr: "10000000",
        tokenAddress: `0x${(pid + 100).toString(16).padStart(40, "0")}`,
        rentalAddress: `0x${(pid + 200).toString(16).padStart(40, "0")}`,
        marketAddress: `0x${(pid + 300).toString(16).padStart(40, "0")}`,
        owner,
      };
    },
    async readPropertySnapshot(meta, { wallets }) {
      this.metrics.rpcCalls++;
      const balances = {};
      for (const w of wallets) balances[w] = (10n * 10n ** 18n).toString();
      return {
        propertyId: meta.propertyId,
        engine: "V2",
        tokenAddress: meta.tokenAddress,
        rentalAddress: meta.rentalAddress,
        marketAddress: meta.marketAddress,
        owner,
        totalSupplyRaw: (100n * 10n ** 18n).toString(),
        ownerBalanceRaw: (50n * 10n ** 18n).toString(),
        pricePerTokenRaw: "100000000",
        epochCount: 1,
        epochsTruncated: false,
        epochs: [{ epochIndex: 0, amountRaw: "1000000000", snapshotTime: 0, timestamp: 1700000000 }],
        accounting: { engine: "V2", totalDeposited: "1000000000", totalClaimed: "0", unclaimed: "1000000000", totalDust: "0", contractUsdcBalance: "1000000000", totalEpochDeposited: "1000000000" },
        balances,
        pendingDividends: {},
      };
    },
  };

  const svc = new ReconciliationService({
    config: loadReconciliationConfig({ RECONCILIATION_BATCH_SIZE: String(propertyCount), RECONCILIATION_AUTO_REPAIR: "false" }),
    blockchainReader: fakeChainReader,
    models,
    lockProvider,
    logger: SILENT_LOGGER,
  });

  const startMem = process.memoryUsage().rss;
  const t0 = process.hrtime.bigint();
  const run = await svc.runReconciliation({ triggerType: "MANUAL", mode: "FULL" });
  const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const endMem = process.memoryUsage().rss;

  console.log(JSON.stringify({
    scenario: `${propertyCount} properties x ${holdersPerProperty} holders`,
    status: run.status,
    recordsChecked: run.totalRecordsChecked,
    matched: run.matchedRecords,
    mismatched: run.mismatchedRecords,
    executionTimeMs: Math.round(elapsedMs * 100) / 100,
    rssDeltaMB: Math.round(((endMem - startMem) / (1024 * 1024)) * 100) / 100,
    peakRssMB: Math.round((endMem / (1024 * 1024)) * 100) / 100,
    rpcCalls: run.metrics.rpcCalls,
    dbOps: run.metrics.dbOps,
  }, null, 2));
}

runBenchmark(50, 10).catch((err) => {
  console.error(err);
  process.exit(1);
});
