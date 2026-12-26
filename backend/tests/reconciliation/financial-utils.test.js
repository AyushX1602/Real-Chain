const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  USDC_DECIMALS,
  PROP_DECIMALS,
  toBigIntExact,
  decimalToBaseUnits,
  formatBaseUnits,
  compareExact,
  buildCanonicalEventId,
  buildDiscrepancyFingerprint,
  serializeSafe,
  verifyV1AccountingInvariant,
  verifyV2AccountingInvariant,
  computeConsistencyPercent,
} = require("../../services/reconciliation/financial-utils");

describe("financial-utils (exact BigInt arithmetic)", () => {
  it("handles huge uint256 values without floating-point precision loss", () => {
    const big1 = "1234567890123456789012345678901234567890";
    const big2 = "1234567890123456789012345678901234567889";
    const cmp = compareExact(big1, big2, 0n);
    assert.equal(cmp.matched, false);
    assert.equal(cmp.diff, "1");
    assert.equal(cmp.absDiff, "1");
  });

  it("rejects non-integer floats and unsafe JS numbers", () => {
    assert.throws(() => toBigIntExact(12.34), TypeError);
    assert.throws(() => toBigIntExact(Number.MAX_SAFE_INTEGER + 1), TypeError);
    assert.throws(() => toBigIntExact("abc"), TypeError);
  });

  it("converts human decimals to exact base units and back (6dp & 18dp)", () => {
    const usdcRaw = decimalToBaseUnits("5000.123456", USDC_DECIMALS);
    assert.equal(usdcRaw, 5000123456n);
    assert.equal(formatBaseUnits(usdcRaw, USDC_DECIMALS), "5000.123456");

    const propRaw = decimalToBaseUnits("33.123456789012345678", PROP_DECIMALS);
    assert.equal(propRaw, 33123456789012345678n);
    assert.equal(formatBaseUnits(propRaw, PROP_DECIMALS), "33.123456789012345678");
  });

  it("rejects extra precision that would silently truncate", () => {
    assert.throws(() => decimalToBaseUnits("1.1234567", USDC_DECIMALS), RangeError);
  });

  it("distinguishes legitimate rounding dust from real mismatches", () => {
    const dust = compareExact("1000000", "999995", 10n);
    assert.equal(dust.matched, false);
    assert.equal(dust.withinDust, true);
    assert.equal(dust.diff, "5");

    const realMismatch = compareExact("1000000", "999900", 10n);
    assert.equal(realMismatch.withinDust, false);
    assert.equal(realMismatch.diff, "100");
  });

  it("builds deterministic canonical event IDs and fingerprints", () => {
    const id1 = buildCanonicalEventId({
      chainId: 84532,
      contractAddress: "0xAbC",
      transactionHash: "0xDef",
      logIndex: 3,
    });
    const id2 = buildCanonicalEventId({
      chainId: 84532,
      contractAddress: "0xabc",
      transactionHash: "0xdef",
      logIndex: 3,
    });
    assert.equal(id1, id2);
    assert.equal(id1, "84532:0xabc:0xdef:3");

    const fp1 = buildDiscrepancyFingerprint({
      chainId: 84532,
      contractAddress: "0xABC",
      entityType: "HOLDING",
      entityId: "holding:0:0x111",
      category: "OWNERSHIP_MISMATCH",
    });
    const fp2 = buildDiscrepancyFingerprint({
      chainId: 84532,
      contractAddress: "0xabc",
      entityType: "holding",
      entityId: "HOLDING:0:0x111",
      category: "ownership_mismatch",
    });
    assert.equal(fp1, fp2);
  });

  it("serializes BigInts safely for JSON API responses", () => {
    const out = serializeSafe({ amount: 999999999999999999999999n, nested: [1n, 2n] });
    assert.deepEqual(out, { amount: "999999999999999999999999", nested: ["1", "2"] });
  });

  it("verifies V2 invariant totalDeposited == totalClaimed + unclaimed + totalDust", () => {
    const valid = verifyV2AccountingInvariant({
      totalDeposited: "1000000000",
      totalClaimed: "400000000",
      totalDust: "17",
      contractUsdcBalance: "600000000",
      dustToleranceRaw: 0n,
    });
    assert.equal(valid.valid, true);
    assert.equal(valid.exactMatch, true);
    assert.equal(valid.unclaimed, "599999983");

    const broken = verifyV2AccountingInvariant({
      totalDeposited: "1000000000",
      totalClaimed: "400000000",
      totalDust: "17",
      contractUsdcBalance: "500000000",
      dustToleranceRaw: 0n,
    });
    assert.equal(broken.valid, false);
    assert.equal(broken.difference, "100000000");
  });

  it("verifies V1 invariant and flags claimed > deposited", () => {
    const ok = verifyV1AccountingInvariant({
      totalEpochDeposited: "1000000000",
      contractUsdcBalance: "700000000",
      dbTotalClaimed: "300000000",
    });
    assert.equal(ok.valid, true);
    assert.equal(ok.impliedClaimed, "300000000");

    const overClaimed = verifyV1AccountingInvariant({
      totalEpochDeposited: "1000000000",
      contractUsdcBalance: "700000000",
      dbTotalClaimed: "1500000000",
    });
    assert.equal(overClaimed.valid, false);
    assert.equal(overClaimed.claimedExceedsDeposited, true);
  });

  it("never returns 100% consistency when zero records are verified", () => {
    assert.equal(computeConsistencyPercent({ matchedRecords: 0, mismatchedRecords: 0 }), null);
    assert.equal(computeConsistencyPercent({ matchedRecords: 8, mismatchedRecords: 2 }), 80);
    assert.equal(computeConsistencyPercent({ matchedRecords: 10, mismatchedRecords: 0 }), 100);
  });
});
