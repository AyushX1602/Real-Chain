# Automated Financial Reconciliation Engine

Real-Chain uses on-chain smart contracts (`PropertyFactory`, `PropertyToken`, `RentalDistribution` V1/V2, `Marketplace`) as the **authoritative source of truth**, and MongoDB as a secondary CQRS read projection.

The Automated Financial Reconciliation Engine continuously verifies that MongoDB projections match confirmed blockchain state using **exact `BigInt` integer arithmetic**, detects discrepancies and reorganizations without fabricating balances on RPC failures, and executes **auditable, DB-only recovery** when explicitly authorized.

## Quick Links

- [Architecture & Extension Guide](reconciliation-architecture.md)
- [Safe Recovery, Reorgs & Migrations](reconciliation-recovery.md)
- [Testing & Benchmarking](reconciliation-testing.md)

## Verified Records & Invariants

- **Property Ownership**: `Property.owner` vs `PropertyToken.owner()`.
- **Total Token Supply**: `Property.totalSupply` vs `PropertyToken.totalSupply()` (`100 * 1e18` wei).
- **Owner Unsold Supply**: `Property.tokensRemaining` vs `PropertyToken.balanceOf(owner)`.
- **Investor Holdings**: `Holding.balance` (exact `18dp` decimal string) vs `PropertyToken.balanceOf(wallet)`.
- **Holdings Conservation**: `sum(Holding.balance) <= PropertyToken.totalSupply()` (catches duplicate `Transfer` replays).
- **Rental Epochs**: `Epoch` count and exact `amountRaw` (`6dp` USDC) vs `RentalDistribution.getEpoch(i)`.
- **Property Rent Total**: `Property.totalRentDeposited` vs exact sum of on-chain epoch deposits.
- **V1 Dividend Accounting**: `totalEpochDeposited == impliedClaimed + contractUsdcBalance` (and `claimed <= deposited`).
- **V2 Dividend Accounting**: `totalDeposited == totalClaimed + unclaimed + totalDust` (`PRECISION = 1e24`).
- **Duplicate Transactions**: Flags duplicate `txHash` entries inside MongoDB.

## Configuration (`.env`)

| Variable | Default | Purpose |
|---|---|---|
| `RECONCILIATION_ENABLED` | `true` | Enables background scheduler |
| `RECONCILIATION_INTERVAL_MS` | `300000` | Scheduler interval (5 min default) |
| `RECONCILIATION_AUTO_REPAIR` | `false` | Safe default: manual approval required |
| `RECONCILIATION_BATCH_SIZE` | `100` | Max properties per reconciliation batch |
| `RECONCILIATION_MAX_RETRIES` | `3` | Retry count with exponential backoff |
| `RECONCILIATION_RPC_TIMEOUT_MS` | `30000` | Per-RPC call timeout |
| `RECONCILIATION_JOB_TIMEOUT_MS` | `240000` | Max run duration |
| `RECONCILIATION_LOCK_TTL_MS` | `600000` | MongoDB distributed lease TTL |
| `RECONCILIATION_CONFIRMATIONS` | `12` (`0` local) | Confirmation depth before pinning target block |
| `RECONCILIATION_MAX_REORG_DEPTH` | `64` | Auto-repair halts if reorg exceeds this depth |
| `RECONCILIATION_INDEXER_LAG_BLOCKS` | `25` | Lag threshold to classify drift as `INFO` |
| `RECONCILIATION_DUST_TOLERANCE_USDC_RAW` | `100` | Legitimate rounding dust (`$0.0001` USDC) |
| `RECONCILIATION_DUST_TOLERANCE_TOKEN_RAW` | `0` | Token wei dust tolerance |
| `RECONCILIATION_ADMIN_EMAILS` | `""` | Comma-separated allowlist for admin access |
| `RECONCILIATION_ADMIN_WALLETS` | `""` | Comma-separated wallet allowlist |
| `RECONCILIATION_ALLOW_OWNER_READ` | `true` | Allow `role: "owner"` to view health/discrepancies |
| `RECONCILIATION_ALLOW_OWNER_REPAIR` | `false` | Keep `false` unless owners should approve repairs |

## Admin API Endpoints (`/api/admin/reconciliation`)

All endpoints require a valid JWT bearer token (`Authorization: Bearer <token>`).

| Method | Path | Privilege | Description |
|---|---|---|---|
| `GET` | `/health` | Read | Overall synchronization health, schedule, target block, lag |
| `GET` | `/summary` | Read | Aggregated KPIs, consistency %, category/severity breakdown |
| `GET` | `/runs` | Read | Paginated reconciliation run history |
| `GET` | `/discrepancies` | Read | Filtered, sorted, paginated discrepancies |
| `GET` | `/discrepancies/:id` | Read | Single discrepancy + append-only audit trail |
| `GET` | `/audit-logs` | Read | Paginated append-only audit logs |
| `GET` | `/export?format=csv\|json` | Read | Authorized report export (CSV formula-injection safe) |
| `POST` | `/run` | Admin | Dispatch manual `INCREMENTAL` or `FULL` run (`202 Accepted` by default) |
| `POST` | `/discrepancies/:id/preview` | Read | Dry-run repair proposal (zero DB mutation) |
| `POST` | `/discrepancies/:id/repair` | Admin | Apply authorized DB-only repair + independent re-verification |

## Provisioning a Local Admin Account

Public registration (`POST /api/auth/signup`) intentionally allows only `owner`, `investor`, and `tenant` roles — **never** `admin`.

To access `/admin/reconciliation` locally, use either:

### Option A: Create or Promote an Admin Account via CLI (Recommended)

```bash
# Local Node
cd backend
npm run provision:admin -- --email admin@realchain.local --password "<strong-password-10+-chars>"

# Docker Compose
docker exec realchain-backend node scripts/provision-admin.js --email admin@realchain.local --password "<strong-password-10+-chars>"

# Or promote an existing account without resetting its password
docker exec realchain-backend node scripts/provision-admin.js --email existing@example.com --promote-existing
```

### Option B: Environment Allowlist

Set either variable in `.env` and restart the backend container:

```env
RECONCILIATION_ADMIN_EMAILS=your-email@example.com
RECONCILIATION_ADMIN_WALLETS=0xYourWalletAddress
```

The backend computes `isReconciliationAdmin` on `/api/auth/login`, `/api/auth/wallet-login`, and `/api/auth/me`. The frontend `AdminRoute` and Navbar **"Reconciliation"** link follow that backend-computed flag, while every mutating/technical backend endpoint enforces `requireReconciliationAdmin`.

## Admin Dashboard

Navigate to **`/admin/reconciliation`** in the React app to open the **Real-Chain Financial Health Center**:

- **Financial Overview**: Live health status, consistency % (strictly computed from verified records only — never `100%` when 0 records are checked), unverified/skipped counts, indexer lag, target block, and auto-repair status.
- **Discrepancy Management**: Searchable/filterable table with View Details, Dry-Run Preview, Confirm Repair modal (showing exact before/after DB values), and CSV/JSON export.
- **Analytics**: Pure SVG charts for discrepancies over time, duration, indexer lag, and category breakdown / resolution rate.
- **History & Audit Logs**: Full execution history and append-only audit log viewer.

## Security Guarantees

- **Zero Private Keys**: `BlockchainReader` is strictly read-only.
- **No On-Chain Writes**: Repairs modify only derived MongoDB collections (`Holding`, `Property`, `Epoch`).
- **RBAC**: Investors/tenants receive `403`; unauthenticated requests receive `401`.
- **Append-Only Audit Trail**: `ReconciliationAuditLog` rejects updates and deletes in Mongoose middleware.
- **NoSQL & CSV Injection Safe**: Query filters validate enums/integers, regex searches are escaped, CSV cells neutralize formula prefixes.

## Known Limitations

- `Transaction` historical backfill for missing `claim` event hashes (`REPLAY_RENTAL_EVENTS` policy) requires an event-log replay from the indexer and is flagged for admin review rather than auto-repaired.
- MongoDB multi-document transactions require a replica set; on standalone MongoDB, single-document atomic upserts are used safely.
- When MongoDB is offline, `/api/admin/reconciliation/health` returns `UNAVAILABLE` and other endpoints return `503`.
