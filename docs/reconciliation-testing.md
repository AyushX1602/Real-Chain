# Reconciliation Testing & Benchmarking

## Running the Test Suites

### 1. Existing Smart Contract Regression Suite (Hardhat)

```bash
npx hardhat test
```

### 2. Backend Reconciliation Unit, Integration, Failure-Injection & RBAC Tests

Uses Node's built-in `node:test` runner (zero extra dependencies):

```bash
cd backend
npm test
```

Covered suites:
- `tests/reconciliation/financial-utils.test.js` — exact `BigInt` precision, float rejection, 6dp/18dp conversions, dust tolerance, canonical event IDs, fingerprints, V1/V2 invariants, consistency % edge case.
- `tests/reconciliation/discrepancy-detector.test.js` — exact match, crash-after-claim dividend mismatch, ownership mismatch, duplicate Transfer replay overflow, missing epoch, duplicate txHash, indexer lag classification, missing property.
- `tests/reconciliation/engine-and-recovery.test.js` — clean run, empty DB, RPC failure without zero-fabrication, timeout enforcement, distributed lock contention, idempotent discrepancy dedup, dry-run preview vs authorized repair + append-only audit logs, injected MongoDB write failure, deep reorg auto-repair halt, auto-repair disabled by default.
- `tests/reconciliation/api-auth.test.js` — 401 unauthenticated, 403 investor, owner read vs repair policy, admin & allowlist approval.

### 3. Reproducible Performance Benchmark

```bash
cd backend
npm run benchmark:reconciliation
```

Measured local baseline (`50 properties x 10 holders = 950 records verified` using in-memory doubles):
- Execution time: `60.74 ms`
- RSS memory delta: `6.65 MB` (`108.48 MB` peak RSS)
- RPC calls: `102`
- DB operations: `252`
