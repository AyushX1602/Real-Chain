const mongoose = require("mongoose");

// ─────────────────────────────────────────────────────────────────────────────
// IndexedEvent — canonical on-chain event ledger for idempotency & reorg safety.
//
// Uniquely keyed by (chainId, contractAddress, transactionHash, logIndex).
// Prevents duplicate Transfer/Rental/Marketplace deltas when replaying ranges
// or recovering from backend crashes mid-batch.
// ─────────────────────────────────────────────────────────────────────────────

const IndexedEventSchema = new mongoose.Schema({
  chainId: { type: Number, required: true },
  contractAddress: { type: String, required: true, lowercase: true },
  transactionHash: { type: String, required: true, lowercase: true },
  logIndex: { type: Number, required: true },
  eventName: { type: String, required: true },
  propertyId: { type: Number, default: null },
  blockNumber: { type: Number, required: true },
  blockHash: { type: String, lowercase: true, default: null },
  orphaned: { type: Boolean, default: false },
  payload: { type: mongoose.Schema.Types.Mixed, default: null },
  processedAt: { type: Date, default: Date.now },
}, {
  timestamps: true,
});

IndexedEventSchema.index(
  { chainId: 1, contractAddress: 1, transactionHash: 1, logIndex: 1 },
  { unique: true }
);
IndexedEventSchema.index({ chainId: 1, blockNumber: -1, orphaned: 1 });
IndexedEventSchema.index({ propertyId: 1, eventName: 1, blockNumber: -1 });

module.exports = mongoose.model("IndexedEvent", IndexedEventSchema);
