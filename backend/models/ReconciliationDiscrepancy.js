const mongoose = require("mongoose");

const DISCREPANCY_CATEGORIES = [
  "OWNERSHIP_MISMATCH",
  "DIVIDEND_MISMATCH",
  "MISSING_TRANSACTION",
  "DUPLICATE_TRANSACTION",
  "MISSING_BLOCKCHAIN_EVENT",
  "INCORRECT_TRANSACTION_STATUS",
  "TOKEN_BALANCE_MISMATCH",
  "FINANCIAL_ACCOUNTING_MISMATCH",
  "BLOCKCHAIN_REORGANIZATION",
  "INDEXER_SYNCHRONIZATION_DELAY",
  "RPC_VERIFICATION_FAILURE",
  "DATABASE_VERIFICATION_FAILURE",
  "ROUNDING_DUST",
];

const DISCREPANCY_SEVERITIES = ["INFO", "WARNING", "HIGH", "CRITICAL"];

const DISCREPANCY_STATUSES = [
  "DETECTED",
  "UNDER_REVIEW",
  "REPAIR_PENDING",
  "REPAIRED",
  "VERIFIED",
  "RESOLVED",
  "FAILED",
  "IGNORED",
];

const VALID_TRANSITIONS = Object.freeze({
  DETECTED: ["UNDER_REVIEW", "REPAIR_PENDING", "REPAIRED", "FAILED", "IGNORED"],
  UNDER_REVIEW: ["REPAIR_PENDING", "REPAIRED", "RESOLVED", "IGNORED", "FAILED"],
  REPAIR_PENDING: ["REPAIRED", "FAILED", "UNDER_REVIEW", "IGNORED"],
  REPAIRED: ["VERIFIED", "RESOLVED", "FAILED", "DETECTED"],
  VERIFIED: ["RESOLVED", "DETECTED"],
  RESOLVED: ["DETECTED"], // allow reopening if a previously resolved issue regresses
  FAILED: ["REPAIR_PENDING", "UNDER_REVIEW", "REPAIRED", "IGNORED", "DETECTED"],
  IGNORED: ["UNDER_REVIEW", "DETECTED"],
});

function canTransitionStatus(fromStatus, toStatus) {
  if (fromStatus === toStatus) return true;
  const allowed = VALID_TRANSITIONS[fromStatus];
  return Array.isArray(allowed) && allowed.includes(toStatus);
}

const ReconciliationDiscrepancySchema = new mongoose.Schema({
  discrepancyId: { type: String, required: true, unique: true, index: true },
  runId: { type: String, required: true, index: true },
  fingerprint: { type: String, required: true, index: true },
  entityType: {
    type: String,
    enum: [
      "PROPERTY",
      "HOLDING",
      "EPOCH",
      "DIVIDEND_ACCOUNTING",
      "USER_DIVIDEND",
      "TRANSACTION",
      "INDEXER_CHECKPOINT",
      "SYSTEM",
    ],
    required: true,
  },
  entityId: { type: String, required: true },
  propertyId: { type: Number, default: null },
  wallet: { type: String, lowercase: true, default: null },
  chainId: { type: Number, default: null },
  contractAddress: { type: String, lowercase: true, default: null },
  transactionHash: { type: String, default: null },
  blockNumber: { type: Number, default: null },
  blockHash: { type: String, default: null },
  unit: { type: String, default: "RAW" }, // e.g., USDC_6DP, PROP_18DP, BOOLEAN, COUNT, BLOCKS
  expectedValue: { type: String, default: null }, // Exact BigInt decimal string or JSON string
  actualValue: { type: String, default: null },
  difference: { type: String, default: null },
  category: { type: String, enum: DISCREPANCY_CATEGORIES, required: true },
  severity: { type: String, enum: DISCREPANCY_SEVERITIES, required: true },
  status: { type: String, enum: DISCREPANCY_STATUSES, required: true, default: "DETECTED" },
  repairable: { type: Boolean, default: false },
  repairPolicy: { type: String, default: null },
  description: { type: String, default: "" },
  metadata: { type: mongoose.Schema.Types.Mixed, default: null },
  firstDetectedAt: { type: Date, required: true, default: Date.now },
  lastDetectedAt: { type: Date, required: true, default: Date.now },
  occurrenceCount: { type: Number, default: 1, min: 1 },
  resolvedAt: { type: Date, default: null },
  resolutionDetails: { type: mongoose.Schema.Types.Mixed, default: null },
}, {
  timestamps: true,
});

ReconciliationDiscrepancySchema.index({ status: 1, severity: 1, lastDetectedAt: -1 });
ReconciliationDiscrepancySchema.index({ category: 1, lastDetectedAt: -1 });
ReconciliationDiscrepancySchema.index({ propertyId: 1, entityType: 1 });
ReconciliationDiscrepancySchema.index({ fingerprint: 1, status: 1 });

const ReconciliationDiscrepancy = mongoose.model(
  "ReconciliationDiscrepancy",
  ReconciliationDiscrepancySchema
);

module.exports = ReconciliationDiscrepancy;
module.exports.DISCREPANCY_CATEGORIES = DISCREPANCY_CATEGORIES;
module.exports.DISCREPANCY_SEVERITIES = DISCREPANCY_SEVERITIES;
module.exports.DISCREPANCY_STATUSES = DISCREPANCY_STATUSES;
module.exports.VALID_TRANSITIONS = VALID_TRANSITIONS;
module.exports.canTransitionStatus = canTransitionStatus;
