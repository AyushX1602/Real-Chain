// ─────────────────────────────────────────────────────────────────────────────
// financial-utils.js — exact BigInt financial arithmetic, unit normalization,
// canonical event identity, and Real-Chain V1/V2 accounting invariant checks.
//
// ZERO floating-point math is used for blockchain financial calculations.
// All amounts are passed, compared, and serialized as decimal BigInt strings.
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require("crypto");

const USDC_DECIMALS = 6;
const PROP_DECIMALS = 18;
const V2_PRECISION = 10n ** 24n;
const TOTAL_PROP_SUPPLY_RAW = 100n * (10n ** BigInt(PROP_DECIMALS)); // 100 * 1e18

/**
 * Safely parse an exact integer input (bigint, decimal string, or safe integer)
 * into a BigInt. Rejects floats, NaN, Infinity, and malformed strings.
 */
function toBigIntExact(value, label = "value") {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      throw new TypeError(`${label} must be an exact integer (received non-integer number: ${value})`);
    }
    if (!Number.isSafeInteger(value)) {
      throw new TypeError(`${label} exceeds Number.MAX_SAFE_INTEGER; pass a decimal string or BigInt`);
    }
    return BigInt(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) throw new TypeError(`${label} must not be empty`);
    if (/^-?\d+$/.test(trimmed)) return BigInt(trimmed);
    if (/^0x[0-9a-fA-F]+$/.test(trimmed)) return BigInt(trimmed);
    throw new TypeError(`${label} must be an integer decimal or hex string (received: "${value}")`);
  }
  throw new TypeError(`${label} cannot be converted to exact BigInt (type: ${typeof value})`);
}

/**
 * Convert a human decimal string (e.g. "1234.567890") into exact base units
 * using pure string manipulation (zero floating point).
 */
function decimalToBaseUnits(value, decimals) {
  if (typeof value === "bigint") return value;
  const str = String(value).trim();
  const match = str.match(/^(-)?(\d+)(?:\.(\d+))?$/);
  if (!match) {
    throw new TypeError(`Invalid decimal amount "${value}" for ${decimals} decimals`);
  }
  const sign = match[1] ? -1n : 1n;
  const intPart = match[2];
  const fracRaw = match[3] || "";
  if (fracRaw.length > decimals) {
    const truncated = fracRaw.slice(decimals);
    if (/[1-9]/.test(truncated)) {
      throw new RangeError(`Amount "${value}" exceeds ${decimals} decimal precision`);
    }
  }
  const fracPart = fracRaw.slice(0, decimals).padEnd(decimals, "0");
  return sign * BigInt(intPart + fracPart);
}

/**
 * Format a base-unit BigInt into a human-readable decimal string without
 * losing precision (never passes through JS Number).
 */
function formatBaseUnits(value, decimals) {
  const bi = toBigIntExact(value, "amount");
  const negative = bi < 0n;
  const abs = negative ? -bi : bi;
  const divisor = 10n ** BigInt(decimals);
  const whole = abs / divisor;
  const frac = abs % divisor;
  if (decimals === 0 || frac === 0n) {
    return `${negative ? "-" : ""}${whole.toString()}`;
  }
  const fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.toString()}.${fracStr}`;
}

/**
 * Normalize a value into base units (USDC 6dp or PROP 18dp).
 * Accepts BigInt or decimal base-unit string directly; if humanDecimal=true,
 * parses a human decimal string strictly.
 */
function normalizeUnits(value, decimals, { humanDecimal = false } = {}) {
  if (value === null || value === undefined) return null;
  if (humanDecimal) return decimalToBaseUnits(value, decimals);
  return toBigIntExact(value, "amount");
}

function absBigInt(v) {
  return v < 0n ? -v : v;
}

/**
 * Compare two exact integer values with optional non-negative dust tolerance.
 * Returns { expected, actual, diff, absDiff, matched, withinDust }.
 * diff = expected - actual (positive means DB is under-reporting vs chain).
 */
function compareExact(expectedRaw, actualRaw, dustToleranceRaw = 0n) {
  const expected = toBigIntExact(expectedRaw, "expected");
  const actual = toBigIntExact(actualRaw, "actual");
  const tolerance = toBigIntExact(dustToleranceRaw, "dustTolerance");
  if (tolerance < 0n) {
    throw new RangeError("dustTolerance must be non-negative");
  }
  const diff = expected - actual;
  const absDiff = absBigInt(diff);
  return {
    expected: expected.toString(),
    actual: actual.toString(),
    diff: diff.toString(),
    absDiff: absDiff.toString(),
    matched: diff === 0n,
    withinDust: diff !== 0n && absDiff <= tolerance,
  };
}

/**
 * Build a deterministic canonical event ID.
 */
function buildCanonicalEventId({ chainId, contractAddress, transactionHash, logIndex }) {
  if (chainId === undefined || chainId === null) throw new TypeError("chainId is required");
  if (!contractAddress) throw new TypeError("contractAddress is required");
  if (!transactionHash) throw new TypeError("transactionHash is required");
  if (logIndex === undefined || logIndex === null || !Number.isInteger(Number(logIndex))) {
    throw new TypeError("logIndex must be an integer");
  }
  return [
    String(chainId),
    String(contractAddress).toLowerCase(),
    String(transactionHash).toLowerCase(),
    String(Number(logIndex)),
  ].join(":");
}

/**
 * Build a deterministic discrepancy fingerprint for deduplication across runs.
 */
function buildDiscrepancyFingerprint({ chainId, contractAddress, entityType, entityId, category }) {
  const raw = [
    String(chainId ?? "unknown"),
    String(contractAddress ?? "none").toLowerCase(),
    String(entityType || "").toUpperCase(),
    String(entityId || "").toLowerCase(),
    String(category || "").toUpperCase(),
  ].join("|");
  return crypto.createHash("sha256").update(raw).digest("hex").slice(0, 32);
}

/**
 * JSON-safe serializer that converts BigInt values to decimal strings.
 */
function serializeSafe(value) {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(serializeSafe);
  if (value && typeof value === "object") {
    if (value instanceof Date) return value.toISOString();
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = serializeSafe(v);
    }
    return out;
  }
  return value;
}

/**
 * Verify RentalDistributionV2 accounting invariant derived directly from
 * contracts/RentalDistributionV2.sol:
 *   totalDeposited == totalClaimed + unclaimed + totalDust
 * where on-chain accountingState() defines:
 *   unclaimed = usdcBalance >= totalDust ? usdcBalance - totalDust : 0
 * Also verifies contract USDC balance covers claimed + unclaimed? No —
 * usdcBalance holds (unclaimed + dust), so:
 *   totalDeposited == totalClaimed + usdcBalance
 */
function verifyV2AccountingInvariant({ totalDeposited, totalClaimed, totalDust, contractUsdcBalance, dustToleranceRaw = 0n }) {
  const deposited = toBigIntExact(totalDeposited, "totalDeposited");
  const claimed = toBigIntExact(totalClaimed, "totalClaimed");
  const dust = toBigIntExact(totalDust, "totalDust");
  const balance = toBigIntExact(contractUsdcBalance, "contractUsdcBalance");
  const tolerance = toBigIntExact(dustToleranceRaw, "dustToleranceRaw");

  const unclaimed = balance >= dust ? (balance - dust) : 0n;
  const accounted = claimed + unclaimed + dust;
  const diff = deposited - accounted;
  const absDiff = absBigInt(diff);

  return {
    engine: "V2",
    valid: absDiff <= tolerance,
    exactMatch: diff === 0n,
    withinDust: diff !== 0n && absDiff <= tolerance,
    invariant: "totalDeposited == totalClaimed + unclaimed + totalDust",
    totalDeposited: deposited.toString(),
    totalClaimed: claimed.toString(),
    unclaimed: unclaimed.toString(),
    totalDust: dust.toString(),
    contractUsdcBalance: balance.toString(),
    difference: diff.toString(),
    claimedExceedsDeposited: claimed > deposited,
  };
}

/**
 * Verify RentalDistribution V1 epoch/balance invariant derived from
 * contracts/RentalDistribution.sol:
 *   sum(epoch.totalAmount) >= contractUsdcBalance (unless direct USDC donations)
 *   and totalClaimedImplied = sum(epoch.totalAmount) - contractUsdcBalance >= 0
 */
function verifyV1AccountingInvariant({ totalEpochDeposited, contractUsdcBalance, dbTotalClaimed = null, dustToleranceRaw = 0n }) {
  const deposited = toBigIntExact(totalEpochDeposited, "totalEpochDeposited");
  const balance = toBigIntExact(contractUsdcBalance, "contractUsdcBalance");
  const tolerance = toBigIntExact(dustToleranceRaw, "dustToleranceRaw");

  const surplusOverDeposited = balance > deposited ? (balance - deposited) : 0n;
  const impliedClaimed = deposited >= balance ? (deposited - balance) : 0n;

  const result = {
    engine: "V1",
    invariant: "totalEpochDeposited == impliedClaimed + contractUsdcBalance (balance <= totalEpochDeposited)",
    totalEpochDeposited: deposited.toString(),
    contractUsdcBalance: balance.toString(),
    impliedClaimed: impliedClaimed.toString(),
    surplusOverDeposited: surplusOverDeposited.toString(),
    valid: surplusOverDeposited <= tolerance,
    exactMatch: surplusOverDeposited === 0n,
    claimedExceedsDeposited: false,
  };

  if (dbTotalClaimed !== null && dbTotalClaimed !== undefined) {
    const dbClaimed = toBigIntExact(dbTotalClaimed, "dbTotalClaimed");
    const claimCmp = compareExact(impliedClaimed, dbClaimed, tolerance);
    result.dbClaimedComparison = claimCmp;
    result.claimedExceedsDeposited = dbClaimed > deposited;
    if (!claimCmp.matched && !claimCmp.withinDust) {
      result.valid = false;
    }
  }

  return result;
}

/**
 * Compute data consistency percentage strictly from verified records.
 * Never returns 100 when totalVerified is 0.
 */
function computeConsistencyPercent({ matchedRecords = 0, mismatchedRecords = 0 }) {
  const verified = Number(matchedRecords) + Number(mismatchedRecords);
  if (!Number.isFinite(verified) || verified <= 0) return null;
  const pct = (Number(matchedRecords) / verified) * 100;
  return Math.round(pct * 100) / 100;
}

/**
 * Safely convert a Mongoose/plain JS number (like Transaction.amount in human USDC)
 * into an exact raw BigInt string for comparison. Uses fixed-decimal string
 * formatting to avoid scientific notation issues.
 */
function humanNumberToBaseUnits(num, decimals) {
  if (num === null || num === undefined) return 0n;
  if (typeof num === "bigint") return num;
  if (typeof num === "string") return decimalToBaseUnits(num, decimals);
  if (!Number.isFinite(num)) throw new TypeError(`Invalid non-finite number: ${num}`);
  return decimalToBaseUnits(num.toFixed(decimals), decimals);
}

module.exports = {
  USDC_DECIMALS,
  PROP_DECIMALS,
  V2_PRECISION,
  TOTAL_PROP_SUPPLY_RAW,
  toBigIntExact,
  decimalToBaseUnits,
  humanNumberToBaseUnits,
  formatBaseUnits,
  normalizeUnits,
  absBigInt,
  compareExact,
  buildCanonicalEventId,
  buildDiscrepancyFingerprint,
  serializeSafe,
  verifyV2AccountingInvariant,
  verifyV1AccountingInvariant,
  computeConsistencyPercent,
};
