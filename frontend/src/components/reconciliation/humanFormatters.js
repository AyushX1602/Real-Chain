// ─────────────────────────────────────────────────────────────────────────────
// humanFormatters.js — Plain-language, BigInt-safe display formatters for the
// Real-Chain Financial Health Center.
//
// Translates raw blockchain / database records (wei, 6dp USDC, enums, null)
// into clear language for property owners and operators, without losing
// numeric precision or converting large token strings through JS Number().
// ─────────────────────────────────────────────────────────────────────────────

const CATEGORY_LABELS = {
  MISSING_BLOCKCHAIN_EVENT: "Missing in App Database",
  OWNERSHIP_MISMATCH: "Ownership Mismatch",
  DIVIDEND_MISMATCH: "Dividend Mismatch",
  TOKEN_BALANCE_MISMATCH: "Token Balance Mismatch",
  MISSING_TRANSACTION: "Missing Rent Deposit",
  DUPLICATE_TRANSACTION: "Duplicate Transaction",
  FINANCIAL_ACCOUNTING_MISMATCH: "Accounting Mismatch",
  BLOCKCHAIN_REORGANIZATION: "Network Reorg Detected",
  INDEXER_SYNCHRONIZATION_DELAY: "Normal Sync Delay",
  RPC_VERIFICATION_FAILURE: "Blockchain Connection Issue",
  DATABASE_VERIFICATION_FAILURE: "Database Read Issue",
  ROUNDING_DUST: "Minor Rounding Dust",
  INCORRECT_TRANSACTION_STATUS: "Transaction Status Mismatch",
};

const STATUS_LABELS = {
  DETECTED: "Needs Attention",
  UNDER_REVIEW: "Under Review",
  REPAIR_PENDING: "Sync Pending",
  REPAIRED: "Synced",
  VERIFIED: "Verified",
  RESOLVED: "Resolved",
  FAILED: "Sync Failed",
  IGNORED: "Ignored",
};

const ACTION_LABELS = {
  DETECTED: "Issue Detected",
  REPAIR_PREVIEW: "Sync Previewed",
  REPAIR_APPLIED: "Database Synced",
  REPAIR_FAILED: "Sync Failed",
  REPAIR_BLOCKED_POLICY: "Blocked by Safety Policy",
  VERIFICATION_PASSED: "Verified Match",
  VERIFICATION_FAILED: "Verification Failed",
  STATUS_CHANGED: "Status Updated",
  REORG_DETECTED: "Network Reorg Detected",
  REORG_RECOVERY_HALTED: "Recovery Halted",
};

const SENTINEL_LABELS = {
  MISSING_PROPERTY: "Not yet synced",
  ADDRESS_MISMATCH: "Owner differs",
  DUPLICATE: "Duplicate entry",
  MISMATCH: "Values differ",
};

export function shortAddr(addr) {
  if (!addr || typeof addr !== "string") return "—";
  const trimmed = addr.trim();
  if (/^0x[a-fA-F0-9]{40}$/.test(trimmed)) {
    return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
  }
  return trimmed;
}

function addThousandSeparators(intStr) {
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Format an exact integer string (e.g. USDC 6dp or PROP 18dp) using pure
 * BigInt division/modulo — never passes through IEEE-754 Number().
 */
export function formatRawDecimal(rawStr, decimals = 6, maxFrac = 2) {
  if (rawStr === null || rawStr === undefined || rawStr === "") return "—";
  const str = String(rawStr).trim();
  if (!/^-?\d+$/.test(str)) return str;

  try {
    const bi = BigInt(str);
    const negative = bi < 0n;
    const abs = negative ? -bi : bi;
    const factor = 10n ** BigInt(decimals);
    const whole = abs / factor;
    const rem = abs % factor;
    const sign = negative ? "-" : "";
    const wholeFormatted = addThousandSeparators(whole.toString());

    if (decimals === 0 || maxFrac === 0) {
      return `${sign}${wholeFormatted}`;
    }

    const paddedFrac = rem.toString().padStart(decimals, "0");
    if (decimals === 6 && maxFrac === 2) {
      const shown = paddedFrac.slice(0, 2);
      const rest = paddedFrac.slice(2);
      // If there are non-zero sub-cent digits, show trimmed precision up to 6dp
      if (/[1-9]/.test(rest)) {
        return `${sign}${wholeFormatted}.${paddedFrac.replace(/0+$/, "")}`;
      }
      return `${sign}${wholeFormatted}.${shown}`;
    }

    const trimmedFrac = paddedFrac.replace(/0+$/, "");
    if (!trimmedFrac) return `${sign}${wholeFormatted}`;
    const sliced = trimmedFrac.length > maxFrac ? trimmedFrac.slice(0, maxFrac) : trimmedFrac;
    return `${sign}${wholeFormatted}.${sliced.replace(/0+$/, "") || "0"}`;
  } catch {
    return str;
  }
}

export function formatCategoryLabel(category) {
  if (!category) return "Unknown Issue";
  return CATEGORY_LABELS[category] || String(category).replace(/_/g, " ");
}

export function formatStatusLabel(status) {
  if (!status) return "Unknown";
  return STATUS_LABELS[status] || String(status).replace(/_/g, " ");
}

export function formatActionLabel(action) {
  if (!action) return "Activity";
  return ACTION_LABELS[action] || String(action).replace(/_/g, " ");
}

export function formatEntityLabel(disc) {
  if (!disc) return { title: "Record", subtitle: "" };
  const pid = disc.propertyId;
  const entityType = disc.entityType;
  const entityId = String(disc.entityId || "");

  if (entityType === "PROPERTY") {
    if (entityId.endsWith(":owner")) {
      return { title: `Property #${pid ?? "?"} Owner`, subtitle: "Ownership address record" };
    }
    if (entityId.endsWith(":totalSupply")) {
      return { title: `Property #${pid ?? "?"} Supply`, subtitle: "Total token supply" };
    }
    if (entityId.endsWith(":tokensRemaining")) {
      return { title: `Property #${pid ?? "?"} Available Tokens`, subtitle: "Owner unsold tokens" };
    }
    if (entityId.endsWith(":totalRentDeposited")) {
      return { title: `Property #${pid ?? "?"} Rent Total`, subtitle: "Cumulative deposited rent" };
    }
    return {
      title: pid != null ? `Property #${pid}` : entityId,
      subtitle: "On-chain property record",
    };
  }

  if (entityType === "HOLDING") {
    if (entityId.endsWith(":holdingsSum")) {
      return { title: `All Holdings · Property #${pid ?? "?"}`, subtitle: "Total investor token sum" };
    }
    return {
      title: `Investor Balance · Property #${pid ?? "?"}`,
      subtitle: disc.wallet ? shortAddr(disc.wallet) : entityId,
    };
  }

  if (entityType === "EPOCH") {
    if (entityId.endsWith(":epochCount")) {
      return { title: `Rent Cycles · Property #${pid ?? "?"}`, subtitle: "Total deposited epochs" };
    }
    const idx = disc.metadata?.epochIndex ?? entityId.split(":").pop();
    return {
      title: `Rent Cycle #${idx} · Property #${pid ?? "?"}`,
      subtitle: "Rental deposit epoch",
    };
  }

  if (entityType === "USER_DIVIDEND") {
    return {
      title: `Pending Rent · Property #${pid ?? "?"}`,
      subtitle: disc.wallet ? shortAddr(disc.wallet) : entityId,
    };
  }

  if (entityType === "DIVIDEND_ACCOUNTING") {
    return {
      title: `Rent Pool Accounting · Property #${pid ?? "?"}`,
      subtitle: "Contract payout balance check",
    };
  }

  if (entityType === "TRANSACTION") {
    return {
      title: "Transaction Record",
      subtitle: disc.transactionHash ? shortAddr(disc.transactionHash) : entityId,
    };
  }

  if (entityType === "INDEXER_CHECKPOINT") {
    return {
      title: "Sync Checkpoint",
      subtitle: disc.chainId ? `Network #${disc.chainId}` : entityId,
    };
  }

  if (entityType === "SYSTEM") {
    return {
      title: "Blockchain Connection",
      subtitle: entityId,
    };
  }

  return { title: entityType || "Record", subtitle: entityId };
}

export function formatHumanValue(val, unit, side = "any") {
  if (val === null || val === undefined || val === "") return "—";
  const str = String(val).trim();

  if (SENTINEL_LABELS[str]) return SENTINEL_LABELS[str];

  if (unit === "EXISTS") {
    if (str === "true") return "Listed on Blockchain";
    if (str === "false") return side === "chain" ? "Not on Blockchain" : "Not in App Yet";
  }

  if (unit === "USDC_6DP") {
    if (/^-?\d+$/.test(str)) {
      return `${formatRawDecimal(str, 6, 2)} USDC`;
    }
  }

  if (unit === "PROP_18DP") {
    if (/^-?\d+$/.test(str)) {
      return `${formatRawDecimal(str, 18, 4)} PROP`;
    }
  }

  if (unit === "ADDRESS") {
    return shortAddr(str);
  }

  if (unit === "COUNT") {
    return str;
  }

  return str;
}

export function describeDiscrepancyPlain(disc) {
  if (!disc) return "";
  const pidLabel = disc.propertyId != null ? `Property #${disc.propertyId}` : "this record";
  switch (disc.category) {
    case "MISSING_BLOCKCHAIN_EVENT":
      if (disc.entityType === "PROPERTY") {
        return `${pidLabel} is live on the blockchain, but hasn't appeared in the website database yet. Syncing will copy its verified details so it displays accurately in the app.`;
      }
      return `A confirmed event for ${pidLabel} exists on the blockchain, but hasn't been added to the website database yet.`;
    case "OWNERSHIP_MISMATCH":
      if (disc.entityType === "HOLDING") {
        return `An investor's token balance for ${pidLabel} in the website database doesn't match their confirmed blockchain balance. Review the preview before syncing.`;
      }
      return `The recorded owner address for ${pidLabel} differs between the blockchain and the website database. Manual administrator review is required.`;
    case "DIVIDEND_MISMATCH":
      return `The rental income amount recorded in the app for ${pidLabel} differs from the confirmed blockchain value.`;
    case "TOKEN_BALANCE_MISMATCH":
      return `The token supply shown in the website database for ${pidLabel} differs from the confirmed blockchain balance.`;
    case "MISSING_TRANSACTION":
      return `A confirmed rent deposit for ${pidLabel} exists on the blockchain, but is missing from the website database.`;
    case "DUPLICATE_TRANSACTION":
      return `The same blockchain transaction appears more than once in the website database and requires administrator review.`;
    case "FINANCIAL_ACCOUNTING_MISMATCH":
      return `Totals in the website database or contract accounting don't add up as expected. Automatic updates are paused for safety until reviewed.`;
    case "BLOCKCHAIN_REORGANIZATION":
      return `A change in recent blockchain blocks was detected. Automatic database updates are paused until the affected records are verified.`;
    case "INDEXER_SYNCHRONIZATION_DELAY":
      return `The website is still catching up with recent blockchain activity. This is a normal sync delay, not a financial error.`;
    case "RPC_VERIFICATION_FAILURE":
      return `The blockchain network couldn't be reached during this check. No balances were modified or treated as zero.`;
    case "DATABASE_VERIFICATION_FAILURE":
      return `The website database couldn't be read during this check. No records were modified.`;
    case "ROUNDING_DUST":
      return `A tiny rounding difference (within accepted dust tolerance) was noted from on-chain reward math.`;
    default:
      return disc.description || "A difference was detected between the blockchain and the website database.";
  }
}

export function formatSimpleSeverity(severity) {
  switch (String(severity || "").toUpperCase()) {
    case "CRITICAL": return "Urgent";
    case "HIGH": return "Important";
    case "WARNING": return "Check Soon";
    case "INFO": return "Info";
    default: return "Info";
  }
}

export function describeProblemOneLiner(disc) {
  if (!disc) return "This website record doesn't match the blockchain yet.";
  switch (disc.category) {
    case "MISSING_BLOCKCHAIN_EVENT":
      if (disc.entityType === "PROPERTY") {
        return "This property is live on the blockchain, but isn't showing up on the website yet.";
      }
      return "An update exists on the blockchain, but isn't showing up on the website yet.";
    case "OWNERSHIP_MISMATCH":
      if (disc.entityType === "HOLDING") {
        return "An investor's token balance on the website doesn't match the blockchain.";
      }
      return "The property owner shown on the website doesn't match the blockchain.";
    case "DIVIDEND_MISMATCH":
      return "The rent amount shown on the website doesn't match the blockchain.";
    case "TOKEN_BALANCE_MISMATCH":
      return "The available token count on the website doesn't match the blockchain.";
    case "MISSING_TRANSACTION":
      return "A rent deposit exists on the blockchain, but isn't listed on the website yet.";
    case "DUPLICATE_TRANSACTION":
      return "The same transaction is listed twice on the website.";
    case "FINANCIAL_ACCOUNTING_MISMATCH":
      return "The payout totals don't add up as expected — paused safely for review.";
    case "BLOCKCHAIN_REORGANIZATION":
      return "Recent blockchain blocks shifted — paused safely until re-verified.";
    case "INDEXER_SYNCHRONIZATION_DELAY":
      return "The website is still catching up with recent activity — no action needed.";
    case "RPC_VERIFICATION_FAILURE":
      return "Couldn't reach the blockchain network just now. No data was changed.";
    case "DATABASE_VERIFICATION_FAILURE":
      return "Couldn't read the website database just now. No data was changed.";
    case "ROUNDING_DUST":
      return "Tiny rounding difference from reward math — no action needed.";
    default:
      return "This website record doesn't match the blockchain yet.";
  }
}

function titleCaseKey(key) {
  return String(key)
    .replace(/([A-Z])/g, " $1")
    .replace(/_/g, " ")
    .replace(/^./, (c) => c.toUpperCase())
    .trim();
}

function formatUnixDate(ts) {
  if (!ts) return "—";
  try {
    return new Date(Number(ts) * 1000).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return String(ts);
  }
}

export function describeState(stateObj, policy, isProposed = false) {
  if (!stateObj || typeof stateObj !== "object") {
    return {
      headline: isProposed ? "No record update proposed" : "Not recorded in the app yet",
      rows: [
        {
          label: "Current Status",
          value: isProposed ? "No changes pending" : "Missing from website database",
        },
      ],
    };
  }

  if (policy === "UPSERT_PROPERTY_SNAPSHOT") {
    return {
      headline: isProposed
        ? "Will add verified property details to the app"
        : "Currently stored property details",
      rows: [
        { label: "Property Name", value: stateObj.name || "—" },
        { label: "Property ID", value: stateObj.propertyId != null ? `#${stateObj.propertyId}` : "—" },
        { label: "Verified Owner", value: shortAddr(stateObj.owner) },
        {
          label: "Rent Cycles Deposited",
          value: stateObj.epochCount != null ? `${stateObj.epochCount} ${Number(stateObj.epochCount) === 1 ? "cycle" : "cycles"}` : "—",
        },
      ],
    };
  }

  if (policy === "SYNC_HOLDING_BALANCE") {
    return {
      headline: isProposed
        ? "Will match confirmed blockchain balance"
        : "Currently shown investor balance",
      rows: [
        {
          label: "Token Balance",
          value: stateObj.balance != null ? `${formatRawDecimal(stateObj.balance, 18, 4)} PROP` : "—",
        },
      ],
    };
  }

  if (policy === "SYNC_PROPERTY_SUPPLY") {
    const totalVal = stateObj.totalSupplyRaw != null
      ? `${formatRawDecimal(stateObj.totalSupplyRaw, 18, 4)} PROP`
      : stateObj.totalSupply != null ? `${stateObj.totalSupply} PROP` : "—";
    const availRaw = stateObj.tokensRemainingRaw ?? null;
    const availVal = availRaw != null
      ? `${formatRawDecimal(availRaw, 18, 4)} PROP`
      : stateObj.tokensRemaining != null ? `${stateObj.tokensRemaining} PROP` : "—";
    return {
      headline: isProposed
        ? "Will match confirmed blockchain supply"
        : "Currently shown token supply",
      rows: [
        { label: "Total Supply", value: totalVal },
        { label: "Available Tokens", value: availVal },
      ],
    };
  }

  if (policy === "SYNC_PROPERTY_RENT_TOTAL") {
    const rentVal = stateObj.totalRentDepositedRaw != null
      ? `${formatRawDecimal(stateObj.totalRentDepositedRaw, 6, 2)} USDC`
      : stateObj.totalRentDeposited != null ? `${stateObj.totalRentDeposited} USDC` : "—";
    return {
      headline: isProposed
        ? "Will match total on-chain rent deposits"
        : "Currently shown rent total",
      rows: [
        { label: "Total Rent Deposited", value: rentVal },
        ...(stateObj.epochCount != null ? [{ label: "Rent Cycles", value: String(stateObj.epochCount) }] : []),
      ],
    };
  }

  if (policy === "UPSERT_EPOCH") {
    const amtVal = stateObj.amountRaw != null
      ? `${formatRawDecimal(stateObj.amountRaw, 6, 2)} USDC`
      : stateObj.amount != null ? `${stateObj.amount} USDC` : "—";
    return {
      headline: isProposed
        ? "Will add verified rent cycle from blockchain"
        : "Currently stored rent cycle",
      rows: [
        ...(stateObj.epochIndex != null ? [{ label: "Rent Cycle", value: `#${stateObj.epochIndex}` }] : []),
        { label: "Deposit Amount", value: amtVal },
        ...(stateObj.timestamp != null ? [{ label: "Date", value: formatUnixDate(stateObj.timestamp) }] : []),
      ],
    };
  }

  if (policy === "SYNC_MISSING_EPOCHS") {
    return {
      headline: isProposed
        ? "Will sync missing rent cycles from blockchain"
        : "Currently stored rent cycles",
      rows: [
        ...(stateObj.epochCount != null ? [{ label: "Total Rent Cycles", value: String(stateObj.epochCount) }] : []),
        ...(stateObj.epochsToUpsert != null ? [{ label: "Cycles to Sync", value: String(stateObj.epochsToUpsert) }] : []),
      ],
    };
  }

  // Generic human-readable fallback for any other state object
  const rows = Object.entries(stateObj)
    .filter(([, v]) => v !== undefined && (typeof v !== "object" || v === null))
    .slice(0, 8)
    .map(([k, v]) => {
      let formatted = v === null ? "—" : String(v);
      if (typeof v === "string" && /^0x[a-fA-F0-9]{40}$/.test(v)) {
        formatted = shortAddr(v);
      }
      return { label: titleCaseKey(k), value: formatted };
    });

  return {
    headline: isProposed ? "Proposed update from blockchain" : "Current website database record",
    rows: rows.length > 0 ? rows : [{ label: "Details", value: "Available in technical view" }],
  };
}
