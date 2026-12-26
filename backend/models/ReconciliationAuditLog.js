const mongoose = require("mongoose");

// ─────────────────────────────────────────────────────────────────────────────
// ReconciliationAuditLog — append-only audit trail for every repair, preview,
// verification, and status change executed by the reconciliation engine.
//
// Updates and deletions are rejected through normal Mongoose interfaces.
// ─────────────────────────────────────────────────────────────────────────────

const ReconciliationAuditLogSchema = new mongoose.Schema({
  auditId: { type: String, required: true, unique: true, index: true },
  discrepancyId: { type: String, required: true, index: true },
  runId: { type: String, default: null, index: true },
  action: {
    type: String,
    enum: [
      "DETECTED",
      "REPAIR_PREVIEW",
      "REPAIR_APPLIED",
      "REPAIR_FAILED",
      "REPAIR_BLOCKED_POLICY",
      "VERIFICATION_PASSED",
      "VERIFICATION_FAILED",
      "STATUS_CHANGED",
      "REORG_DETECTED",
      "REORG_RECOVERY_HALTED",
    ],
    required: true,
  },
  entityType: { type: String, required: true },
  entityId: { type: String, required: true },
  targetCollection: { type: String, default: null },
  originalValue: { type: mongoose.Schema.Types.Mixed, default: null },
  correctedValue: { type: mongoose.Schema.Types.Mixed, default: null },
  reason: { type: String, required: true },
  actor: { type: String, required: true, default: "system" },
  actorRole: { type: String, default: "system" },
  dryRun: { type: Boolean, default: false },
  blockNumber: { type: Number, default: null },
  blockHash: { type: String, default: null },
  verificationResult: { type: mongoose.Schema.Types.Mixed, default: null },
  timestamp: { type: Date, required: true, default: Date.now, immutable: true },
}, {
  timestamps: false,
  versionKey: false,
});

ReconciliationAuditLogSchema.index({ timestamp: -1 });
ReconciliationAuditLogSchema.index({ action: 1, timestamp: -1 });

// Enforce append-only semantics via Mongoose middleware.
function rejectMutation() {
  return Promise.reject(new Error("ReconciliationAuditLog is append-only and cannot be modified or deleted"));
}
ReconciliationAuditLogSchema.pre("updateOne", rejectMutation);
ReconciliationAuditLogSchema.pre("updateMany", rejectMutation);
ReconciliationAuditLogSchema.pre("findOneAndUpdate", rejectMutation);
ReconciliationAuditLogSchema.pre("deleteOne", rejectMutation);
ReconciliationAuditLogSchema.pre("deleteMany", rejectMutation);
ReconciliationAuditLogSchema.pre("findOneAndDelete", rejectMutation);

module.exports = mongoose.model("ReconciliationAuditLog", ReconciliationAuditLogSchema);
