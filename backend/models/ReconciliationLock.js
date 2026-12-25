const mongoose = require("mongoose");

// ─────────────────────────────────────────────────────────────────────────────
// ReconciliationLock — MongoDB-backed distributed lease lock.
//
// Prevents overlapping reconciliation jobs across multiple Node.js instances
// or concurrent scheduled + manual triggers. Automatic TTL cleanup handles
// crashed workers whose leases expire.
// ─────────────────────────────────────────────────────────────────────────────

const ReconciliationLockSchema = new mongoose.Schema({
  lockKey: { type: String, required: true, unique: true },
  ownerId: { type: String, required: true },
  runId: { type: String, default: null },
  acquiredAt: { type: Date, required: true, default: Date.now },
  expiresAt: { type: Date, required: true },
}, {
  versionKey: false,
});

ReconciliationLockSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const ReconciliationLock = mongoose.model("ReconciliationLock", ReconciliationLockSchema);

async function acquireLock(lockKey, ownerId, ttlMs, runId = null) {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);
  try {
    const doc = await ReconciliationLock.findOneAndUpdate(
      {
        lockKey,
        $or: [
          { expiresAt: { $lte: now } },
          { ownerId },
        ],
      },
      {
        $set: { ownerId, runId, acquiredAt: now, expiresAt },
        $setOnInsert: { lockKey },
      },
      { upsert: true, returnDocument: "after" }
    );
    return { acquired: Boolean(doc && doc.ownerId === ownerId), lock: doc };
  } catch (err) {
    // E11000 duplicate key means another instance holds a live unexpired lease.
    if (err?.code === 11000) return { acquired: false, lock: null };
    throw err;
  }
}

async function releaseLock(lockKey, ownerId) {
  const res = await ReconciliationLock.deleteOne({ lockKey, ownerId });
  return res.deletedCount > 0;
}

module.exports = ReconciliationLock;
module.exports.acquireLock = acquireLock;
module.exports.releaseLock = releaseLock;
