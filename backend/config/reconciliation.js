// ─────────────────────────────────────────────────────────────────────────────
// backend/config/reconciliation.js — validated configuration for the
// Automated Financial Reconciliation Engine.
//
// All defaults are conservative and safe:
//   - autoRepair is DISABLED by default (opt-in via RECONCILIATION_AUTO_REPAIR=true)
//   - Confirmation depth defaults to 12 on live/testnet chains, 0 on local Hardhat
//   - Never reads or stores any wallet private key
// ─────────────────────────────────────────────────────────────────────────────

const path = require("path");
const fs = require("fs");

function parseBool(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const v = String(value).trim().toLowerCase();
  if (v === "true" || v === "1" || v === "yes") return true;
  if (v === "false" || v === "0" || v === "no") return false;
  return fallback;
}

function parseIntClamped(value, fallback, min, max) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

function parseList(value) {
  if (!value) return [];
  return String(value)
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function detectDefaultConfirmations() {
  try {
    const addrPath = path.resolve(__dirname, "../../deployed-addresses.json");
    if (fs.existsSync(addrPath)) {
      const addrs = JSON.parse(fs.readFileSync(addrPath, "utf8"));
      const net = String(addrs?.network || "").toLowerCase();
      if (net === "localhost" || net === "hardhat") return 0;
    }
  } catch { /* fall through to safe testnet default */ }
  const mode = String(process.env.VITE_NETWORK_MODE || "").toLowerCase();
  if (mode === "local" || mode === "localhost" || mode === "hardhat") return 0;
  return 12;
}

function loadReconciliationConfig(env = process.env) {
  const defaultConfirmations = detectDefaultConfirmations();

  const config = {
    enabled: parseBool(env.RECONCILIATION_ENABLED, true),
    intervalMs: parseIntClamped(env.RECONCILIATION_INTERVAL_MS, 300_000, 10_000, 86_400_000),
    autoRepair: parseBool(env.RECONCILIATION_AUTO_REPAIR, false),
    batchSize: parseIntClamped(env.RECONCILIATION_BATCH_SIZE, 100, 1, 1000),
    maxRetries: parseIntClamped(env.RECONCILIATION_MAX_RETRIES, 3, 0, 10),
    retryBaseDelayMs: parseIntClamped(env.RECONCILIATION_RETRY_BASE_MS, 500, 50, 30_000),
    rpcTimeoutMs: parseIntClamped(env.RECONCILIATION_RPC_TIMEOUT_MS, 30_000, 1_000, 120_000),
    jobTimeoutMs: parseIntClamped(env.RECONCILIATION_JOB_TIMEOUT_MS, 240_000, 10_000, 1_800_000),
    lockTtlMs: parseIntClamped(env.RECONCILIATION_LOCK_TTL_MS, 600_000, 30_000, 3_600_000),
    confirmations: parseIntClamped(env.RECONCILIATION_CONFIRMATIONS, defaultConfirmations, 0, 1024),
    maxReorgDepth: parseIntClamped(env.RECONCILIATION_MAX_REORG_DEPTH, 64, 1, 2048),
    indexerLagThresholdBlocks: parseIntClamped(env.RECONCILIATION_INDEXER_LAG_BLOCKS, 25, 1, 10_000),
    // Dust tolerances in raw base units (USDC 6dp: 100 = $0.0001, PROP 18dp: 0)
    dustToleranceUsdcRaw: String(env.RECONCILIATION_DUST_TOLERANCE_USDC_RAW || "100"),
    dustToleranceTokenRaw: String(env.RECONCILIATION_DUST_TOLERANCE_TOKEN_RAW || "0"),
    concurrency: parseIntClamped(env.RECONCILIATION_CONCURRENCY, 3, 1, 16),
    startupCheckDelayMs: parseIntClamped(env.RECONCILIATION_STARTUP_DELAY_MS, 15_000, 0, 300_000),
    // Access control allowlists (lowercase)
    adminEmails: parseList(env.RECONCILIATION_ADMIN_EMAILS),
    adminWallets: parseList(env.RECONCILIATION_ADMIN_WALLETS),
    allowOwnerRead: parseBool(env.RECONCILIATION_ALLOW_OWNER_READ, true),
    allowOwnerRepair: parseBool(env.RECONCILIATION_ALLOW_OWNER_REPAIR, false),
  };

  return validateReconciliationConfig(config);
}

function validateReconciliationConfig(config) {
  const errors = [];

  if (!/^\d+$/.test(config.dustToleranceUsdcRaw)) {
    errors.push("RECONCILIATION_DUST_TOLERANCE_USDC_RAW must be a non-negative integer string");
  }
  if (!/^\d+$/.test(config.dustToleranceTokenRaw)) {
    errors.push("RECONCILIATION_DUST_TOLERANCE_TOKEN_RAW must be a non-negative integer string");
  }
  if (config.lockTtlMs < config.jobTimeoutMs) {
    errors.push("RECONCILIATION_LOCK_TTL_MS must be >= RECONCILIATION_JOB_TIMEOUT_MS");
  }

  return {
    ...config,
    valid: errors.length === 0,
    validationErrors: errors,
  };
}

module.exports = {
  loadReconciliationConfig,
  validateReconciliationConfig,
  parseBool,
  parseIntClamped,
};
