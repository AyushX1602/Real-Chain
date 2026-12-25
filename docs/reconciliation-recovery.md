# Safe Recovery, Reorg Handling & Schema Migrations

## 11-Step Controlled Recovery Workflow

1. Detect discrepancy via `detectPropertyDiscrepancies()`.
2. Record original MongoDB state before any mutation.
3. Re-query authoritative blockchain state at a confirmed block (`latest - confirmations`).
4. Verify block hash and confirmation depth.
5. Check whether the discrepancy category and `repairPolicy` are allowlisted for DB-only repair.
6. Build a proposed DB-only correction (`buildRepairPlan`).
7. Validate the correction against current DB state.
8. Apply the correction atomically (Mongoose transaction on replica sets; atomic `findOneAndUpdate` fallback on standalone MongoDB).
9. Append an immutable entry to `ReconciliationAuditLog`.
10. Re-read and verify the repaired DB record against the confirmed blockchain target.
11. Transition discrepancy status to `RESOLVED` **only** after verification passes.

## Approved DB-Only Repair Policies

| Policy | Target Collection | Modifies On-Chain? |
|---|---|---|
| `SYNC_HOLDING_BALANCE` | `holdings` | No |
| `SYNC_PROPERTY_SUPPLY` | `properties` | No |
| `SYNC_PROPERTY_RENT_TOTAL` | `properties` | No |
| `UPSERT_EPOCH` | `epochs` | No |
| `SYNC_MISSING_EPOCHS` | `epochs` | No |
| `UPSERT_PROPERTY_SNAPSHOT` | `properties` | No |

High-risk mismatches (`OWNERSHIP_MISMATCH`, `FINANCIAL_ACCOUNTING_MISMATCH`, `DUPLICATE_TRANSACTION`, `BLOCKCHAIN_REORGANIZATION`) are **never** auto-repaired and always require administrator review.

## Blockchain Reorganization Handling

- `backend/jobs/indexer.js` stores `lastBlockHash` on `IndexerCheckpoint` and records canonical events in `IndexedEvent` keyed uniquely by `(chainId, contractAddress, transactionHash, logIndex)`.
- During each reconciliation run, stored checkpoint hashes are compared against canonical chain headers at the same block numbers.
- If a mismatch is detected, a `CRITICAL` `BLOCKCHAIN_REORGANIZATION` discrepancy is raised.
- If the reorg depth exceeds `RECONCILIATION_MAX_REORG_DEPTH` (default `64`), automatic repair is **halted** for the run.

## Schema Changes & Rollback

All schema changes are **additive and backward compatible**:

- New collections: `reconciliationruns`, `reconciliationdiscrepancies`, `reconciliationauditlogs`, `reconciliationlocks`, `indexedevents`.
- New optional fields on `Transaction`: `contractAddress`, `logIndex`, `blockNumber`, `blockHash`, `amountRaw`, `orphaned`.
- New optional field on `IndexerCheckpoint`: `lastBlockHash`.
- New enum value on `AuthUser.role`: `"admin"`.

### Rollback Procedure

1. Set `RECONCILIATION_ENABLED=false` and restart the backend.
2. Revert application code deployment.
3. Existing collections and records continue operating unchanged. Optionally archive/drop the 5 new reconciliation collections if no audit history needs to be retained.
