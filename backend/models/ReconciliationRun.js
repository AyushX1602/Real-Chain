const mongoose = require("mongoose");

const ReconciliationRunSchema = new mongoose.Schema({
  runId: { type: String, required: true, unique: true, index: true },
  triggerType: {
    type: String,
    enum: ["SCHEDULED", "MANUAL", "STARTUP", "RECOVERY"],
    required: true,
    default: "MANUAL",
  },
  mode: {
    type: String,
    enum: ["INCREMENTAL", "FULL"],
    default: "INCREMENTAL",
  },
  status: {
    type: String,
    enum: ["RUNNING", "COMPLETED", "COMPLETED_WITH_DISCREPANCIES", "DEGRADED", "FAILED", "SKIPPED_LOCKED", "CANCELLED"],
    required: true,
    default: "RUNNING",
  },
  initiatedBy: { type: String, default: "system" },
  scope: {
    propertyId: { type: Number, default: null },
    entityTypes: { type: [String], default: undefined },
  },
  startedAt: { type: Date, required: true, default: Date.now },
  completedAt: { type: Date, default: null },
  durationMs: { type: Number, default: null },
  chainId: { type: Number, default: null },
  targetBlockNumber: { type: Number, default: null },
  targetBlockHash: { type: String, default: null },
  latestBlockNumber: { type: Number, default: null },
  confirmations: { type: Number, default: 0 },
  indexerLagBlocks: { type: Number, default: null },
  totalRecordsChecked: { type: Number, default: 0 },
  matchedRecords: { type: Number, default: 0 },
  mismatchedRecords: { type: Number, default: 0 },
  unresolvedRecords: { type: Number, default: 0 },
  repairedRecords: { type: Number, default: 0 },
  skippedRecords: { type: Number, default: 0 },
  unverifiedRecords: { type: Number, default: 0 },
  failedRecords: { type: Number, default: 0 },
  metrics: {
    rpcCalls: { type: Number, default: 0 },
    rpcFailures: { type: Number, default: 0 },
    dbOps: { type: Number, default: 0 },
    peakMemoryBytes: { type: Number, default: 0 },
  },
  reorgDetected: { type: Boolean, default: false },
  reorgDetails: { type: mongoose.Schema.Types.Mixed, default: null },
  errorDetails: { type: String, default: null },
}, {
  timestamps: true,
});

ReconciliationRunSchema.index({ startedAt: -1 });
ReconciliationRunSchema.index({ status: 1, startedAt: -1 });
ReconciliationRunSchema.index({ chainId: 1, targetBlockNumber: -1 });

module.exports = mongoose.model("ReconciliationRun", ReconciliationRunSchema);
