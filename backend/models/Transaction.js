const mongoose = require("mongoose");

const TransactionSchema = new mongoose.Schema({
  txHash:      { type: String, required: true, unique: true },
  type:        { type: String, enum: ["buy", "sell", "deposit", "claim", "listing", "cancel"], required: true },
  from:        { type: String, required: true },  // wallet address
  propertyId:  { type: Number },
  amount:      { type: Number, default: 0 },      // USDC amount (human-readable, e.g. 500.00)
  tokenAmount: { type: Number, default: 0 },      // PROP token amount
  gasMethod:   { type: String, enum: ["eth", "sandbox", "ugf"], default: "eth" },
  gasCostUsd:  { type: Number, default: 0 },      // gas cost in Mock USD (if UGF)
  epochIds:    { type: [Number], default: undefined }, // claimed epoch indexes (claim txs)
  status:      { type: String, enum: ["pending", "confirmed", "failed"], default: "confirmed" },
  chainId:     { type: Number, default: 84532 },
  // Canonical event provenance (added for idempotent indexing & reorg checks)
  contractAddress: { type: String, lowercase: true, default: null },
  logIndex:        { type: Number, default: null },
  blockNumber:     { type: Number, default: null },
  blockHash:       { type: String, lowercase: true, default: null },
  amountRaw:       { type: String, default: null }, // exact uint256 string (USDC 6dp)
  orphaned:        { type: Boolean, default: false },
}, {
  timestamps: true,
});

// Index for fast wallet-based queries
TransactionSchema.index({ from: 1, type: 1 });
TransactionSchema.index({ propertyId: 1 });
TransactionSchema.index({ chainId: 1, blockNumber: -1, orphaned: 1 });

module.exports = mongoose.model("Transaction", TransactionSchema);
