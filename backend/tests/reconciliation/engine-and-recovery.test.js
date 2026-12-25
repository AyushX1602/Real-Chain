const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { ReconciliationService } = require("../../services/reconciliation/reconciliation.service");
const { RpcError, withTimeout } = require("../../services/reconciliation/blockchain-reader");
const { loadReconciliationConfig } = require("../../config/reconciliation");
const { createInMemoryEnv } = require("./in-memory-models");

const SILENT_LOGGER = { info() {}, warn() {}, error() {}, debug() {} };
const OWNER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const INVESTOR = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function makeFakeChainReader(overrides = {}) {
  return {
    factoryAddress: "0xfactory",
    metrics: { rpcCalls: 0, rpcFailures: 0, retries: 0 },
    resetMetrics() { this.metrics = { rpcCalls: 0, rpcFailures: 0, retries: 0 }; },
    async getChainContext() {
      this.metrics.rpcCalls++;
      return {
        chainId: 31337,
        latestBlockNumber: 120,
        confirmations: 12,
        targetBlockNumber: 108,
        targetBlockHash: "0x" + "1".repeat(64),
      };
    },
    async getBlockHeader(bn) {
      this.metrics.rpcCalls++;
      return { number: bn, hash: "0x" + "1".repeat(64) };
    },
    async getPropertyCount() { this.metrics.rpcCalls++; return 1; },
    async getPropertyOnChain(pid) {
      this.metrics.rpcCalls++;
      return {
        propertyId: pid,
        name: "Skyline Residency",
        location: "Bengaluru",
        valueInr: "50000000",
        tokenAddress: "0x1111111111111111111111111111111111111111",
        rentalAddress: "0x2222222222222222222222222222222222222222",
        marketAddress: "0x3333333333333333333333333333333333333333",
        owner: OWNER,
      };
    },
    async readPropertySnapshot(meta) {
      this.metrics.rpcCalls++;
      return {
        propertyId: meta.propertyId,
        engine: "V2",
        tokenAddress: meta.tokenAddress,
        rentalAddress: meta.rentalAddress,
        marketAddress: meta.marketAddress,
        owner: OWNER,
        totalSupplyRaw: (100n * 10n ** 18n).toString(),
        ownerBalanceRaw: (70n * 10n ** 18n).toString(),
        pricePerTokenRaw: "100000000",
        epochCount: 1,
        epochsTruncated: false,
        epochs: [{ epochIndex: 0, amountRaw: "1000000000", snapshotTime: 0, timestamp: 1700000000 }],
        accounting: {
          engine: "V2",
          totalDeposited: "1000000000",
          totalClaimed: "0",
          unclaimed: "1000000000",
          totalDust: "0",
          contractUsdcBalance: "1000000000",
          totalEpochDeposited: "1000000000",
        },
        balances: {
          [OWNER]: (70n * 10n ** 18n).toString(),
          [INVESTOR]: (30n * 10n ** 18n).toString(),
        },
        pendingDividends: {},
      };
    },
    ...overrides,
  };
}

async function seedMatchingDb(models) {
  await models.Property.create({
    propertyId: 0,
    name: "Skyline Residency",
    location: "Bengaluru",
    tokenAddress: "0x1111111111111111111111111111111111111111",
    rentalAddress: "0x2222222222222222222222222222222222222222",
    marketAddress: "0x3333333333333333333333333333333333333333",
    owner: OWNER,
    chainId: 31337,
    totalSupply: 100,
    tokensRemaining: 70,
    totalRentDeposited: 1000,
    epochCount: 1,
  });
  await models.Holding.create({ propertyId: 0, wallet: OWNER, balance: (70n * 10n ** 18n).toString(), chainId: 31337 });
  await models.Holding.create({ propertyId: 0, wallet: INVESTOR, balance: (30n * 10n ** 18n).toString(), chainId: 31337 });
  await models.Epoch.create({ propertyId: 0, epochIndex: 0, amount: 1000, amountRaw: "1000000000", timestamp: 1700000000, chainId: 31337 });
  await models.IndexerCheckpoint.create({
    chainId: 31337,
    contractAddress: "0x1111111111111111111111111111111111111111",
    eventName: "Transfer",
    lastBlock: 108,
    lastBlockHash: "0x" + "1".repeat(64),
  });
}

describe("ReconciliationService & RepairService integration", () => {
  it("completes cleanly when DB and chain match", async () => {
    const { models, lockProvider } = createInMemoryEnv();
    await seedMatchingDb(models);
    const svc = new ReconciliationService({
      config: loadReconciliationConfig({ RECONCILIATION_AUTO_REPAIR: "false" }),
      blockchainReader: makeFakeChainReader(),
      models,
      lockProvider,
      logger: SILENT_LOGGER,
    });
    const run = await svc.runReconciliation({ triggerType: "MANUAL" });
    assert.equal(run.status, "COMPLETED");
    assert.equal(run.mismatchedRecords, 0);
    assert.ok(run.matchedRecords > 0);
  });

  it("handles empty database without crashing", async () => {
    const { models, lockProvider } = createInMemoryEnv();
    const svc = new ReconciliationService({
      config: loadReconciliationConfig({}),
      blockchainReader: makeFakeChainReader({ getPropertyCount: async () => 0 }),
      models,
      lockProvider,
      logger: SILENT_LOGGER,
    });
    const run = await svc.runReconciliation({ triggerType: "SCHEDULED" });
    assert.equal(run.status, "COMPLETED");
    assert.equal(run.totalRecordsChecked, 0);
  });

  it("reports DEGRADED on RPC failure without fabricating zero balances", async () => {
    const { models, lockProvider } = createInMemoryEnv();
    await seedMatchingDb(models);
    const svc = new ReconciliationService({
      config: loadReconciliationConfig({}),
      blockchainReader: makeFakeChainReader({
        async getChainContext() { throw new RpcError("ECONNREFUSED", { code: "RPC_UNREACHABLE", retryable: true }); },
      }),
      models,
      lockProvider,
      logger: SILENT_LOGGER,
    });
    const run = await svc.runReconciliation({ triggerType: "SCHEDULED" });
    assert.equal(run.status, "DEGRADED");
    assert.equal(run.unverifiedRecords, 1);
    const disc = models._rows; // just verify discrepancy recorded
    assert.equal(models.ReconciliationDiscrepancy._rows[0].category, "RPC_VERIFICATION_FAILURE");
    assert.equal(models.Holding._rows[1].balance, (30n * 10n ** 18n).toString());
    assert.equal(disc, undefined);
  });

  it("enforces RPC timeout helper", async () => {
    await assert.rejects(
      () => withTimeout(new Promise((r) => setTimeout(r, 200)), 25, "slowCall"),
      /timed out/
    );
  });

  it("prevents concurrent reconciliation jobs with distributed lock", async () => {
    const { models, lockProvider } = createInMemoryEnv();
    await seedMatchingDb(models);
    await lockProvider.acquire("reconciliation:global", "other-instance:1", 60_000);
    const svc = new ReconciliationService({
      config: loadReconciliationConfig({}),
      blockchainReader: makeFakeChainReader(),
      models,
      lockProvider,
      logger: SILENT_LOGGER,
    });
    const run = await svc.runReconciliation({ triggerType: "SCHEDULED" });
    assert.equal(run.status, "SKIPPED_LOCKED");
  });

  it("deduplicates unresolved discrepancies across repeated runs (idempotency)", async () => {
    const { models, lockProvider } = createInMemoryEnv();
    await seedMatchingDb(models);
    models.Holding._rows[1].balance = (10n * 10n ** 18n).toString(); // stale holding
    const svc = new ReconciliationService({
      config: loadReconciliationConfig({ RECONCILIATION_AUTO_REPAIR: "false" }),
      blockchainReader: makeFakeChainReader(),
      models,
      lockProvider,
      logger: SILENT_LOGGER,
    });
    await svc.runReconciliation({ triggerType: "SCHEDULED" });
    await svc.runReconciliation({ triggerType: "SCHEDULED" });
    const holdingDiscs = models.ReconciliationDiscrepancy._rows.filter((d) => d.entityType === "HOLDING");
    assert.equal(holdingDiscs.length, 1);
    assert.equal(holdingDiscs[0].occurrenceCount, 2);
  });

  it("dry-run preview does NOT mutate DB; authorized repair fixes DB, creates append-only audit logs, and re-verifies", async () => {
    const { models, lockProvider } = createInMemoryEnv();
    await seedMatchingDb(models);
    models.Holding._rows[1].balance = (5n * 10n ** 18n).toString();

    const svc = new ReconciliationService({
      config: loadReconciliationConfig({ RECONCILIATION_AUTO_REPAIR: "false" }),
      blockchainReader: makeFakeChainReader(),
      models,
      lockProvider,
      logger: SILENT_LOGGER,
    });

    await svc.runReconciliation({ triggerType: "MANUAL" });
    const disc = models.ReconciliationDiscrepancy._rows.find((d) => d.entityType === "HOLDING");
    assert.ok(disc);

    // 1. Dry-run preview leaves DB untouched
    const preview = await svc.repairService.previewRepair(disc.discrepancyId, { actor: "admin@test.com", actorRole: "admin" });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.repairable, true);
    assert.equal(preview.onChainModified, false);
    assert.equal(models.Holding._rows[1].balance, (5n * 10n ** 18n).toString());

    // 2. Authorized repair applies DB update & verifies
    const applied = await svc.repairService.applyRepair(disc.discrepancyId, {
      actor: "admin@test.com",
      actorRole: "admin",
      reason: "Verified holding drift repair",
    });
    assert.equal(applied.applied, true);
    assert.equal(applied.verified, true);
    assert.equal(applied.status, "RESOLVED");
    assert.equal(applied.onChainModified, false);
    assert.equal(models.Holding._rows[1].balance, (30n * 10n ** 18n).toString());

    // 3. Audit logs are recorded and append-only
    assert.ok(models.ReconciliationAuditLog._rows.length >= 3);
    await assert.rejects(() => models.ReconciliationAuditLog.deleteOne({}), /append-only/);
  });

  it("handles injected MongoDB write failure safely during repair", async () => {
    const { models, lockProvider } = createInMemoryEnv({
      failWrite: (modelName, op) => modelName === "Holding" && op === "findOneAndUpdate",
    });
    await seedMatchingDb(models);
    models.Holding._rows[1].balance = (5n * 10n ** 18n).toString();
    const svc = new ReconciliationService({
      config: loadReconciliationConfig({ RECONCILIATION_AUTO_REPAIR: "false" }),
      blockchainReader: makeFakeChainReader(),
      models,
      lockProvider,
      logger: SILENT_LOGGER,
    });
    await svc.runReconciliation({ triggerType: "MANUAL" });
    const disc = models.ReconciliationDiscrepancy._rows.find((d) => d.entityType === "HOLDING");
    await assert.rejects(() => svc.repairService.applyRepair(disc.discrepancyId, { actor: "admin" }), /Injected Holding write failure/);
    assert.equal(models.ReconciliationDiscrepancy._rows.find((d) => d.discrepancyId === disc.discrepancyId).status, "FAILED");
  });

  it("detects blockchain reorganization and halts auto-repair when exceeding maxReorgDepth", async () => {
    const { models, lockProvider } = createInMemoryEnv();
    await seedMatchingDb(models);
    models.Holding._rows[1].balance = (5n * 10n ** 18n).toString();
    models.IndexerCheckpoint._rows[0].lastBlock = 10; // depth 110 > maxReorgDepth 64
    models.IndexerCheckpoint._rows[0].lastBlockHash = "0x" + "9".repeat(64);

    const svc = new ReconciliationService({
      config: loadReconciliationConfig({ RECONCILIATION_AUTO_REPAIR: "true", RECONCILIATION_MAX_REORG_DEPTH: "64" }),
      blockchainReader: makeFakeChainReader(),
      models,
      lockProvider,
      logger: SILENT_LOGGER,
    });
    const run = await svc.runReconciliation({ triggerType: "SCHEDULED" });
    assert.equal(run.reorgDetected, true);
    assert.equal(run.status, "DEGRADED");
    assert.equal(run.repairedRecords, 0); // auto-repair halted due to deep reorg!
    assert.equal(models.Holding._rows[1].balance, (5n * 10n ** 18n).toString());
    assert.ok(models.ReconciliationDiscrepancy._rows.some((d) => d.category === "BLOCKCHAIN_REORGANIZATION"));
  });

  it("auto-repair disabled by default leaves mismatched DB unchanged", async () => {
    const { models, lockProvider } = createInMemoryEnv();
    await seedMatchingDb(models);
    models.Holding._rows[1].balance = (5n * 10n ** 18n).toString();
    const svc = new ReconciliationService({
      config: loadReconciliationConfig({}), // default autoRepair=false
      blockchainReader: makeFakeChainReader(),
      models,
      lockProvider,
      logger: SILENT_LOGGER,
    });
    const run = await svc.runReconciliation({ triggerType: "SCHEDULED" });
    assert.equal(run.repairedRecords, 0);
    assert.equal(models.Holding._rows[1].balance, (5n * 10n ** 18n).toString());
  });
});
