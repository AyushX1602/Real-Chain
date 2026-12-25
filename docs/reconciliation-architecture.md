# Reconciliation Architecture & Extension Guide

## Component Architecture

```mermaid
flowchart LR
  SCHED["ReconciliationJob\n(5m Scheduler + Startup Check)"]
  SVC["ReconciliationService\n(Orchestrator + Lock)"]
  LOCK[("ReconciliationLock\n(Distributed Lease)")]
  CHAIN["BlockchainReader\n(Read-Only Ethers v6)"]
  DBR["DatabaseReader\n(Exact BigInt Strings)"]
  DET["DiscrepancyDetector\n(Pure Comparison Engine)"]
  REP["RepairService\n(11-Step DB-Only Recovery)"]
  AUD[("ReconciliationAuditLog\n(Append-Only)")]
  API["Express Admin API\n(/api/admin/reconciliation)"]
  UI["React Health Center\n(/admin/reconciliation)"]

  SCHED --> SVC
  SVC --> LOCK
  SVC --> CHAIN
  SVC --> DBR
  CHAIN --> DET
  DBR --> DET
  DET --> SVC
  SVC --> REP
  REP --> AUD
  API --> SVC
  API --> REP
  UI --> API
```

## Reconciliation & Safe Recovery Sequence

```mermaid
sequenceDiagram
  participant S as Scheduler / Admin
  participant R as ReconciliationService
  participant L as MongoDB Lock
  participant C as BlockchainReader (Read-Only)
  participant D as MongoDB Projections
  participant P as RepairService
  participant A as AuditLog (Append-Only)

  S->>R: triggerRun(mode, propertyId)
  R->>L: acquireLock(lockKey, ownerId, ttlMs)
  alt Lock Held
    L-->>R: acquired=false
    R-->>S: SKIPPED_LOCKED
  else Lock Acquired
    R->>C: getChainContext(confirmations)
    C-->>R: targetBlockNumber, targetBlockHash
    R->>D: getCheckpoints(chainId)
    R->>C: Verify stored block hashes (reorg check)
    R->>D: readPropertySnapshot(propertyId)
    R->>C: readPropertySnapshot(targetBlockNumber)
    R->>R: detectPropertyDiscrepancies() [BigInt]
    alt Dry-Run Preview
      P->>A: REPAIR_PREVIEW
    else Authorized Repair
      P->>C: Re-verify confirmed block state
      P->>D: Atomic DB-only update
      P->>D: Independent post-repair read
      P->>A: REPAIR_APPLIED + VERIFICATION_PASSED
    end
    R->>L: releaseLock(lockKey, ownerId)
  end
```

## Modularity & Reuse for Other EVM Applications

The core comparison logic is deliberately decoupled from Express, Mongoose, and React:

- `financial-utils.js` — pure `BigInt` utilities, canonical event IDs, invariant checkers.
- `discrepancy-detector.js` — pure function accepting normalized `(chainSnap, dbSnap, chainContext)`.
- `blockchain-reader.js` — swappable adapter implementing `getChainContext`, `getBlockHeader`, `getPropertyCount`, `getPropertyOnChain`, and `readPropertySnapshot`.
- `database-reader.js` — swappable adapter implementing `listProperties`, `readPropertySnapshot`, and `getCheckpoints`.

External contributors can integrate another EVM protocol by supplying a custom `blockchainReader` and `databaseReader` pair to `new ReconciliationService({ blockchainReader, databaseReader, models, lockProvider })`.
