// ─────────────────────────────────────────────────────────────────────────────
// discrepancy-detector.js — PURE financial comparison & classification engine.
//
// Zero dependencies on Express, Mongoose, React, or ethers providers.
// Reusable by any EVM-compatible application by supplying normalized snapshots.
//
// Guarantees:
//   - Distinguishes ordinary indexer lag from actual financial corruption.
//   - Distinguishes legitimate V2 rounding dust from real mismatches.
//   - Never treats missing/unverified RPC data as zero balances.
//   - Uses exact BigInt comparisons for all financial quantities.
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require("crypto");
const {
  compareExact,
  buildDiscrepancyFingerprint,
  verifyV1AccountingInvariant,
  verifyV2AccountingInvariant,
  toBigIntExact,
} = require("./financial-utils");

function makeDiscrepancy({
  runId,
  chainId,
  contractAddress,
  entityType,
  entityId,
  propertyId = null,
  wallet = null,
  transactionHash = null,
  blockNumber = null,
  blockHash = null,
  unit = "RAW",
  expectedValue = null,
  actualValue = null,
  difference = null,
  category,
  severity,
  repairable = false,
  repairPolicy = null,
  description = "",
  metadata = null,
}) {
  const fingerprint = buildDiscrepancyFingerprint({
    chainId,
    contractAddress,
    entityType,
    entityId,
    category,
  });
  return {
    discrepancyId: `DISC-${crypto.randomUUID()}`,
    runId,
    fingerprint,
    entityType,
    entityId: String(entityId),
    propertyId,
    wallet: wallet ? String(wallet).toLowerCase() : null,
    chainId,
    contractAddress: contractAddress ? String(contractAddress).toLowerCase() : null,
    transactionHash: transactionHash || null,
    blockNumber,
    blockHash: blockHash || null,
    unit,
    expectedValue: expectedValue != null ? String(expectedValue) : null,
    actualValue: actualValue != null ? String(actualValue) : null,
    difference: difference != null ? String(difference) : null,
    category,
    severity,
    status: "DETECTED",
    repairable: Boolean(repairable),
    repairPolicy,
    description,
    metadata,
  };
}

/**
 * Compare one property's authoritative on-chain snapshot against its MongoDB
 * snapshot at the same pinned target block.
 *
 * Returns {
 *   checked: number,
 *   matched: number,
 *   mismatched: number,
 *   skipped: number,
 *   unverified: number,
 *   discrepancies: Array<Object>,
 *   comparisons: Array<Object>,
 * }
 */
function detectPropertyDiscrepancies({
  runId,
  chainContext,
  chainSnap,
  dbSnap,
  config = {},
}) {
  const dustUsdc = toBigIntExact(config.dustToleranceUsdcRaw ?? "0", "dustToleranceUsdcRaw");
  const dustToken = toBigIntExact(config.dustToleranceTokenRaw ?? "0", "dustToleranceTokenRaw");
  const lagThreshold = Number(config.indexerLagThresholdBlocks ?? 25);

  const discrepancies = [];
  const comparisons = [];
  let checked = 0;
  let matched = 0;
  let mismatched = 0;
  let skipped = 0;
  let unverified = 0;

  const pid = chainSnap.propertyId;
  const { chainId, targetBlockNumber, targetBlockHash } = chainContext;

  // Determine whether the indexer is simply lagging behind targetBlockNumber.
  const minCheckpointBlock = dbSnap.checkpoints?.length
    ? Math.min(...dbSnap.checkpoints.map((c) => Number(c.lastBlock || 0)))
    : null;
  const indexerLagBlocks = minCheckpointBlock != null
    ? Math.max(0, Number(targetBlockNumber) - minCheckpointBlock)
    : null;
  const isIndexerLagging = indexerLagBlocks != null && indexerLagBlocks > lagThreshold;

  const recordComparison = (entry) => {
    comparisons.push({
      propertyId: pid,
      blockNumber: targetBlockNumber,
      blockHash: targetBlockHash,
      ...entry,
    });
  };

  if (!dbSnap.property) {
    checked++;
    mismatched++;
    discrepancies.push(makeDiscrepancy({
      runId,
      chainId,
      contractAddress: chainSnap.tokenAddress,
      entityType: "PROPERTY",
      entityId: `property:${pid}`,
      propertyId: pid,
      blockNumber: targetBlockNumber,
      blockHash: targetBlockHash,
      unit: "EXISTS",
      expectedValue: "true",
      actualValue: "false",
      difference: "MISSING_PROPERTY",
      category: "MISSING_BLOCKCHAIN_EVENT",
      severity: isIndexerLagging ? "INFO" : "HIGH",
      repairable: true,
      repairPolicy: "UPSERT_PROPERTY_SNAPSHOT",
      description: `Property #${pid} exists on-chain at block ${targetBlockNumber} but is missing in MongoDB`,
    }));
    return { checked, matched, mismatched, skipped, unverified, discrepancies, comparisons, indexerLagBlocks };
  }

  // 1. Property owner mismatch
  checked++;
  const dbOwner = String(dbSnap.property.owner || "").toLowerCase();
  const chainOwner = String(chainSnap.owner || "").toLowerCase();
  const ownerMatch = dbOwner === chainOwner;
  recordComparison({
    field: "owner",
    unit: "ADDRESS",
    expectedValue: chainOwner,
    actualValue: dbOwner,
    difference: ownerMatch ? "0" : "MISMATCH",
    status: ownerMatch ? "MATCHED" : "MISMATCHED",
  });
  if (ownerMatch) {
    matched++;
  } else {
    mismatched++;
    discrepancies.push(makeDiscrepancy({
      runId,
      chainId,
      contractAddress: chainSnap.tokenAddress,
      entityType: "PROPERTY",
      entityId: `property:${pid}:owner`,
      propertyId: pid,
      blockNumber: targetBlockNumber,
      blockHash: targetBlockHash,
      unit: "ADDRESS",
      expectedValue: chainOwner,
      actualValue: dbOwner,
      difference: "ADDRESS_MISMATCH",
      category: "OWNERSHIP_MISMATCH",
      severity: "CRITICAL",
      repairable: false, // high-risk ownership change requires admin review
      repairPolicy: "MANUAL_REVIEW_REQUIRED",
      description: `Property #${pid} owner differs between chain (${chainOwner}) and MongoDB (${dbOwner})`,
    }));
  }

  // 2. Total token supply
  if (dbSnap.derived?.totalSupplyRaw != null) {
    checked++;
    const cmp = compareExact(chainSnap.totalSupplyRaw, dbSnap.derived.totalSupplyRaw, dustToken);
    recordComparison({
      field: "totalSupply",
      unit: "PROP_18DP",
      expectedValue: cmp.expected,
      actualValue: cmp.actual,
      difference: cmp.diff,
      status: cmp.matched ? "MATCHED" : cmp.withinDust ? "DUST" : "MISMATCHED",
    });
    if (cmp.matched || cmp.withinDust) {
      matched++;
    } else {
      mismatched++;
      discrepancies.push(makeDiscrepancy({
        runId,
        chainId,
        contractAddress: chainSnap.tokenAddress,
        entityType: "PROPERTY",
        entityId: `property:${pid}:totalSupply`,
        propertyId: pid,
        blockNumber: targetBlockNumber,
        blockHash: targetBlockHash,
        unit: "PROP_18DP",
        expectedValue: cmp.expected,
        actualValue: cmp.actual,
        difference: cmp.diff,
        category: "TOKEN_BALANCE_MISMATCH",
        severity: isIndexerLagging ? "WARNING" : "HIGH",
        repairable: true,
        repairPolicy: "SYNC_PROPERTY_SUPPLY",
        description: `Property #${pid} totalSupply mismatch (chain=${cmp.expected}, db=${cmp.actual})`,
      }));
    }
  } else {
    skipped++;
  }

  // 3. Owner unsold tokensRemaining
  if (dbSnap.derived?.tokensRemainingRaw != null) {
    checked++;
    const cmp = compareExact(chainSnap.ownerBalanceRaw, dbSnap.derived.tokensRemainingRaw, dustToken);
    recordComparison({
      field: "tokensRemaining",
      unit: "PROP_18DP",
      expectedValue: cmp.expected,
      actualValue: cmp.actual,
      difference: cmp.diff,
      status: cmp.matched ? "MATCHED" : cmp.withinDust ? "DUST" : "MISMATCHED",
    });
    if (cmp.matched || cmp.withinDust) {
      matched++;
    } else {
      mismatched++;
      discrepancies.push(makeDiscrepancy({
        runId,
        chainId,
        contractAddress: chainSnap.tokenAddress,
        entityType: "PROPERTY",
        entityId: `property:${pid}:tokensRemaining`,
        propertyId: pid,
        blockNumber: targetBlockNumber,
        blockHash: targetBlockHash,
        unit: "PROP_18DP",
        expectedValue: cmp.expected,
        actualValue: cmp.actual,
        difference: cmp.diff,
        category: isIndexerLagging ? "INDEXER_SYNCHRONIZATION_DELAY" : "TOKEN_BALANCE_MISMATCH",
        severity: isIndexerLagging ? "INFO" : "WARNING",
        repairable: !isIndexerLagging,
        repairPolicy: "SYNC_PROPERTY_SUPPLY",
        description: `Property #${pid} tokensRemaining differs from on-chain owner balance`,
        metadata: { indexerLagBlocks },
      }));
    }
  } else {
    skipped++;
  }

  // 4. Investor Holding token balances (exact 18dp BigInt)
  const allWallets = new Set([
    ...Object.keys(chainSnap.balances || {}),
    ...Object.keys(dbSnap.balances || {}),
  ]);
  for (const wallet of allWallets) {
    const chainBal = chainSnap.balances?.[wallet];
    if (chainBal === undefined) {
      unverified++;
      continue;
    }
    const dbBal = dbSnap.balances?.[wallet] ?? "0";
    checked++;
    const cmp = compareExact(chainBal, dbBal, dustToken);
    recordComparison({
      field: `holding:${wallet}`,
      wallet,
      unit: "PROP_18DP",
      expectedValue: cmp.expected,
      actualValue: cmp.actual,
      difference: cmp.diff,
      status: cmp.matched ? "MATCHED" : cmp.withinDust ? "DUST" : "MISMATCHED",
    });
    if (cmp.matched || cmp.withinDust) {
      matched++;
    } else {
      mismatched++;
      discrepancies.push(makeDiscrepancy({
        runId,
        chainId,
        contractAddress: chainSnap.tokenAddress,
        entityType: "HOLDING",
        entityId: `holding:${pid}:${wallet}`,
        propertyId: pid,
        wallet,
        blockNumber: targetBlockNumber,
        blockHash: targetBlockHash,
        unit: "PROP_18DP",
        expectedValue: cmp.expected,
        actualValue: cmp.actual,
        difference: cmp.diff,
        category: isIndexerLagging ? "INDEXER_SYNCHRONIZATION_DELAY" : "OWNERSHIP_MISMATCH",
        severity: isIndexerLagging ? "INFO" : "HIGH",
        repairable: !isIndexerLagging,
        repairPolicy: "SYNC_HOLDING_BALANCE",
        description: `Holding balance mismatch for property #${pid}, wallet ${wallet}`,
        metadata: { indexerLagBlocks },
      }));
    }
  }

  // 5. Sum of DB Holdings cannot exceed on-chain totalSupply
  if (dbSnap.totalHoldingsRaw != null && !isIndexerLagging) {
    const totalHoldingBi = toBigIntExact(dbSnap.totalHoldingsRaw, "totalHoldingsRaw");
    const totalSupplyBi = toBigIntExact(chainSnap.totalSupplyRaw, "totalSupplyRaw");
    checked++;
    const supplyOk = totalHoldingBi <= totalSupplyBi + dustToken;
    recordComparison({
      field: "holdingsSumVsTotalSupply",
      unit: "PROP_18DP",
      expectedValue: totalSupplyBi.toString(),
      actualValue: totalHoldingBi.toString(),
      difference: (totalSupplyBi - totalHoldingBi).toString(),
      status: supplyOk ? "MATCHED" : "MISMATCHED",
    });
    if (supplyOk) {
      matched++;
    } else {
      mismatched++;
      discrepancies.push(makeDiscrepancy({
        runId,
        chainId,
        contractAddress: chainSnap.tokenAddress,
        entityType: "HOLDING",
        entityId: `property:${pid}:holdingsSum`,
        propertyId: pid,
        blockNumber: targetBlockNumber,
        blockHash: targetBlockHash,
        unit: "PROP_18DP",
        expectedValue: totalSupplyBi.toString(),
        actualValue: totalHoldingBi.toString(),
        difference: (totalSupplyBi - totalHoldingBi).toString(),
        category: "FINANCIAL_ACCOUNTING_MISMATCH",
        severity: "CRITICAL",
        repairable: false,
        repairPolicy: "REBUILD_HOLDINGS_FROM_CHAIN",
        description: `Sum of MongoDB holdings (${totalHoldingBi}) exceeds on-chain totalSupply (${totalSupplyBi}) — likely duplicate Transfer replay`,
      }));
    }
  }

  // 6. Epoch count & individual epoch deposits
  checked++;
  const epochCountCmp = compareExact(chainSnap.epochCount, dbSnap.epochCount, 0n);
  recordComparison({
    field: "epochCount",
    unit: "COUNT",
    expectedValue: epochCountCmp.expected,
    actualValue: epochCountCmp.actual,
    difference: epochCountCmp.diff,
    status: epochCountCmp.matched ? "MATCHED" : "MISMATCHED",
  });
  if (epochCountCmp.matched) {
    matched++;
  } else {
    mismatched++;
    discrepancies.push(makeDiscrepancy({
      runId,
      chainId,
      contractAddress: chainSnap.rentalAddress,
      entityType: "EPOCH",
      entityId: `property:${pid}:epochCount`,
      propertyId: pid,
      blockNumber: targetBlockNumber,
      blockHash: targetBlockHash,
      unit: "COUNT",
      expectedValue: epochCountCmp.expected,
      actualValue: epochCountCmp.actual,
      difference: epochCountCmp.diff,
      category: isIndexerLagging ? "INDEXER_SYNCHRONIZATION_DELAY" : "MISSING_BLOCKCHAIN_EVENT",
      severity: isIndexerLagging ? "INFO" : "HIGH",
      repairable: !isIndexerLagging,
      repairPolicy: "SYNC_MISSING_EPOCHS",
      description: `Property #${pid} epoch count mismatch (chain=${epochCountCmp.expected}, db=${epochCountCmp.actual})`,
      metadata: { indexerLagBlocks },
    }));
  }

  for (const chainEpoch of chainSnap.epochs || []) {
    const dbEpoch = dbSnap.epochByIndex?.[chainEpoch.epochIndex];
    checked++;
    if (!dbEpoch) {
      mismatched++;
      discrepancies.push(makeDiscrepancy({
        runId,
        chainId,
        contractAddress: chainSnap.rentalAddress,
        entityType: "EPOCH",
        entityId: `epoch:${pid}:${chainEpoch.epochIndex}`,
        propertyId: pid,
        blockNumber: targetBlockNumber,
        blockHash: targetBlockHash,
        unit: "USDC_6DP",
        expectedValue: chainEpoch.amountRaw,
        actualValue: "0",
        difference: chainEpoch.amountRaw,
        category: isIndexerLagging ? "INDEXER_SYNCHRONIZATION_DELAY" : "MISSING_TRANSACTION",
        severity: isIndexerLagging ? "INFO" : "HIGH",
        repairable: true,
        repairPolicy: "UPSERT_EPOCH",
        description: `Epoch #${chainEpoch.epochIndex} for property #${pid} is on-chain (${chainEpoch.amountRaw} USDC raw) but missing in MongoDB`,
        metadata: {
          epochIndex: chainEpoch.epochIndex,
          timestamp: chainEpoch.timestamp,
          owner: chainSnap.owner,
        },
      }));
      continue;
    }
    const cmp = compareExact(chainEpoch.amountRaw, dbEpoch.amountRaw, 0n);
    if (cmp.matched) {
      matched++;
    } else {
      mismatched++;
      discrepancies.push(makeDiscrepancy({
        runId,
        chainId,
        contractAddress: chainSnap.rentalAddress,
        entityType: "EPOCH",
        entityId: `epoch:${pid}:${chainEpoch.epochIndex}`,
        propertyId: pid,
        blockNumber: targetBlockNumber,
        blockHash: targetBlockHash,
        unit: "USDC_6DP",
        expectedValue: cmp.expected,
        actualValue: cmp.actual,
        difference: cmp.diff,
        category: "DIVIDEND_MISMATCH",
        severity: "CRITICAL",
        repairable: true,
        repairPolicy: "UPSERT_EPOCH",
        description: `Epoch #${chainEpoch.epochIndex} deposit amount mismatch for property #${pid}`,
        metadata: {
          epochIndex: chainEpoch.epochIndex,
          timestamp: chainEpoch.timestamp,
          owner: chainSnap.owner,
        },
      }));
    }
  }

  // 7. Property totalRentDeposited vs sum of on-chain epochs
  if (dbSnap.derived?.totalRentDepositedRaw != null && !chainSnap.epochsTruncated) {
    checked++;
    const cmp = compareExact(chainSnap.accounting.totalEpochDeposited, dbSnap.derived.totalRentDepositedRaw, dustUsdc);
    recordComparison({
      field: "totalRentDeposited",
      unit: "USDC_6DP",
      expectedValue: cmp.expected,
      actualValue: cmp.actual,
      difference: cmp.diff,
      status: cmp.matched ? "MATCHED" : cmp.withinDust ? "DUST" : "MISMATCHED",
    });
    if (cmp.matched || cmp.withinDust) {
      matched++;
    } else {
      mismatched++;
      discrepancies.push(makeDiscrepancy({
        runId,
        chainId,
        contractAddress: chainSnap.rentalAddress,
        entityType: "PROPERTY",
        entityId: `property:${pid}:totalRentDeposited`,
        propertyId: pid,
        blockNumber: targetBlockNumber,
        blockHash: targetBlockHash,
        unit: "USDC_6DP",
        expectedValue: cmp.expected,
        actualValue: cmp.actual,
        difference: cmp.diff,
        category: "DIVIDEND_MISMATCH",
        severity: "HIGH",
        repairable: true,
        repairPolicy: "SYNC_PROPERTY_RENT_TOTAL",
        description: `Property #${pid} totalRentDeposited drifts from on-chain epoch sum`,
      }));
    }
  }

  // 8. Dividend accounting invariant (V1 vs V2 semantics)
  checked++;
  if (chainSnap.engine === "V2") {
    const inv = verifyV2AccountingInvariant({
      totalDeposited: chainSnap.accounting.totalDeposited,
      totalClaimed: chainSnap.accounting.totalClaimed,
      totalDust: chainSnap.accounting.totalDust,
      contractUsdcBalance: chainSnap.accounting.contractUsdcBalance,
      dustToleranceRaw: dustUsdc,
    });
    recordComparison({
      field: "v2AccountingInvariant",
      unit: "USDC_6DP",
      expectedValue: inv.totalDeposited,
      actualValue: (BigInt(inv.totalClaimed) + BigInt(inv.unclaimed) + BigInt(inv.totalDust)).toString(),
      difference: inv.difference,
      status: inv.valid ? (inv.withinDust ? "DUST" : "MATCHED") : "MISMATCHED",
    });
    if (inv.valid) {
      matched++;
      if (inv.withinDust) {
        discrepancies.push(makeDiscrepancy({
          runId,
          chainId,
          contractAddress: chainSnap.rentalAddress,
          entityType: "DIVIDEND_ACCOUNTING",
          entityId: `accounting:${pid}:v2`,
          propertyId: pid,
          blockNumber: targetBlockNumber,
          blockHash: targetBlockHash,
          unit: "USDC_6DP",
          expectedValue: inv.totalDeposited,
          actualValue: (BigInt(inv.totalClaimed) + BigInt(inv.unclaimed) + BigInt(inv.totalDust)).toString(),
          difference: inv.difference,
          category: "ROUNDING_DUST",
          severity: "INFO",
          repairable: false,
          description: `V2 rounding dust within tolerance (${inv.difference} USDC raw)`,
          metadata: inv,
        }));
      }
    } else {
      mismatched++;
      discrepancies.push(makeDiscrepancy({
        runId,
        chainId,
        contractAddress: chainSnap.rentalAddress,
        entityType: "DIVIDEND_ACCOUNTING",
        entityId: `accounting:${pid}:v2`,
        propertyId: pid,
        blockNumber: targetBlockNumber,
        blockHash: targetBlockHash,
        unit: "USDC_6DP",
        expectedValue: inv.totalDeposited,
        actualValue: (BigInt(inv.totalClaimed) + BigInt(inv.unclaimed) + BigInt(inv.totalDust)).toString(),
        difference: inv.difference,
        category: "FINANCIAL_ACCOUNTING_MISMATCH",
        severity: "CRITICAL",
        repairable: false,
        repairPolicy: "MANUAL_REVIEW_REQUIRED",
        description: `V2 dividend invariant violated: ${inv.invariant}`,
        metadata: inv,
      }));
    }

    // Also compare V2 on-chain totalClaimed vs MongoDB confirmed claim tx sum
    if (!isIndexerLagging) {
      checked++;
      const claimCmp = compareExact(chainSnap.accounting.totalClaimed, dbSnap.totalClaimedRaw || "0", dustUsdc);
      recordComparison({
        field: "totalClaimed",
        unit: "USDC_6DP",
        expectedValue: claimCmp.expected,
        actualValue: claimCmp.actual,
        difference: claimCmp.diff,
        status: claimCmp.matched ? "MATCHED" : claimCmp.withinDust ? "DUST" : "MISMATCHED",
      });
      if (claimCmp.matched || claimCmp.withinDust) {
        matched++;
      } else {
        mismatched++;
        discrepancies.push(makeDiscrepancy({
          runId,
          chainId,
          contractAddress: chainSnap.rentalAddress,
          entityType: "DIVIDEND_ACCOUNTING",
          entityId: `accounting:${pid}:totalClaimed`,
          propertyId: pid,
          blockNumber: targetBlockNumber,
          blockHash: targetBlockHash,
          unit: "USDC_6DP",
          expectedValue: claimCmp.expected,
          actualValue: claimCmp.actual,
          difference: claimCmp.diff,
          category: "DIVIDEND_MISMATCH",
          severity: "HIGH",
          repairable: false, // requires event replay / audit to recover missing claim txHash
          repairPolicy: "REPLAY_RENTAL_EVENTS",
          description: `V2 totalClaimed (${claimCmp.expected}) differs from MongoDB confirmed claim sum (${claimCmp.actual})`,
        }));
      }
    }
  } else {
    // V1 invariant
    const inv = verifyV1AccountingInvariant({
      totalEpochDeposited: chainSnap.accounting.totalEpochDeposited,
      contractUsdcBalance: chainSnap.accounting.contractUsdcBalance,
      dbTotalClaimed: isIndexerLagging ? null : (dbSnap.totalClaimedRaw || "0"),
      dustToleranceRaw: dustUsdc,
    });
    recordComparison({
      field: "v1AccountingInvariant",
      unit: "USDC_6DP",
      expectedValue: inv.impliedClaimed,
      actualValue: isIndexerLagging ? null : (dbSnap.totalClaimedRaw || "0"),
      difference: inv.dbClaimedComparison?.diff ?? inv.surplusOverDeposited,
      status: inv.valid ? "MATCHED" : "MISMATCHED",
    });
    if (inv.valid) {
      matched++;
    } else {
      mismatched++;
      discrepancies.push(makeDiscrepancy({
        runId,
        chainId,
        contractAddress: chainSnap.rentalAddress,
        entityType: "DIVIDEND_ACCOUNTING",
        entityId: `accounting:${pid}:v1`,
        propertyId: pid,
        blockNumber: targetBlockNumber,
        blockHash: targetBlockHash,
        unit: "USDC_6DP",
        expectedValue: inv.impliedClaimed,
        actualValue: dbSnap.totalClaimedRaw || "0",
        difference: inv.dbClaimedComparison?.diff ?? inv.surplusOverDeposited,
        category: inv.claimedExceedsDeposited ? "FINANCIAL_ACCOUNTING_MISMATCH" : "DIVIDEND_MISMATCH",
        severity: inv.claimedExceedsDeposited ? "CRITICAL" : "HIGH",
        repairable: false,
        repairPolicy: "REPLAY_RENTAL_EVENTS",
        description: inv.claimedExceedsDeposited
          ? `MongoDB claimed dividends exceed total V1 deposited rent for property #${pid}`
          : `V1 implied claimed dividends (${inv.impliedClaimed}) differ from MongoDB confirmed claims (${dbSnap.totalClaimedRaw || "0"})`,
        metadata: inv,
      }));
    }
  }

  // 9. Duplicate transactions check
  if (dbSnap.duplicateTxHashes?.length) {
    checked++;
    mismatched++;
    for (const txHash of dbSnap.duplicateTxHashes) {
      discrepancies.push(makeDiscrepancy({
        runId,
        chainId,
        contractAddress: chainSnap.rentalAddress,
        entityType: "TRANSACTION",
        entityId: `tx:${txHash}`,
        propertyId: pid,
        transactionHash: txHash,
        blockNumber: targetBlockNumber,
        blockHash: targetBlockHash,
        unit: "COUNT",
        expectedValue: "1",
        actualValue: ">1",
        difference: "DUPLICATE",
        category: "DUPLICATE_TRANSACTION",
        severity: "HIGH",
        repairable: false,
        repairPolicy: "MANUAL_REVIEW_REQUIRED",
        description: `Duplicate transaction record detected in MongoDB for txHash ${txHash}`,
      }));
    }
  }

  return {
    checked,
    matched,
    mismatched,
    skipped,
    unverified,
    discrepancies,
    comparisons,
    indexerLagBlocks,
  };
}

/**
 * Compare expected vs actual pending dividends for a specific (property, wallet)
 * — directly handles the core scenario where a user claimed on-chain and the
 * backend crashed before updating MongoDB.
 */
function detectPendingDividendMismatch({
  runId,
  chainContext,
  propertyId,
  contractAddress,
  wallet,
  chainPendingRaw,
  dbPendingRaw,
  dustToleranceRaw = "0",
}) {
  const cmp = compareExact(chainPendingRaw, dbPendingRaw, dustToleranceRaw);
  if (cmp.matched || cmp.withinDust) return { matched: true, comparison: cmp, discrepancy: null };
  return {
    matched: false,
    comparison: cmp,
    discrepancy: makeDiscrepancy({
      runId,
      chainId: chainContext.chainId,
      contractAddress,
      entityType: "USER_DIVIDEND",
      entityId: `dividend:${propertyId}:${wallet.toLowerCase()}`,
      propertyId,
      wallet: wallet.toLowerCase(),
      blockNumber: chainContext.targetBlockNumber,
      blockHash: chainContext.targetBlockHash,
      unit: "USDC_6DP",
      expectedValue: cmp.expected,
      actualValue: cmp.actual,
      difference: cmp.diff,
      category: "DIVIDEND_MISMATCH",
      severity: "HIGH",
      repairable: true,
      repairPolicy: "SYNC_USER_PENDING_DIVIDEND",
      description: `Pending dividend mismatch for wallet ${wallet} on property #${propertyId}: chain=${cmp.expected}, db=${cmp.actual}`,
    }),
  };
}

module.exports = {
  makeDiscrepancy,
  detectPropertyDiscrepancies,
  detectPendingDividendMismatch,
};
