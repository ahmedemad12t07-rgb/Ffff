# EMP-012 Data Dictionary (SQLite & Firestore)

## 1. SQLite Persistent Tables (`data/supreme_gold.db`)

All EMP-012 tables are initialized idempotently inside `EMP_012/database/repositories/sqliteEmp012Repo.ts`.

### `emp012_specs` — XAUUSD & Cent Account Specification Registry
| Column | Type | Constraints | Description |
|---|---|---|---|
| `spec_id` | TEXT | PRIMARY KEY | Unique deterministic/generated specification ID |
| `broker_name` | TEXT | NOT NULL | Broker identifier |
| `account_type` | TEXT | NOT NULL | `'CENT' \| 'STANDARD'` |
| `account_currency` | TEXT | NOT NULL | `'USC' \| 'USD' \| 'UNKNOWN'` |
| `is_verified` | INTEGER | NOT NULL | `1` only if all required Cent/contract/tick fields are explicitly verified |
| `validation_status` | TEXT | NOT NULL | `'VERIFIED' \| 'BLOCKED_UNVERIFIED'` |
| `spec_hash` | TEXT | NOT NULL | SHA-256 digest of normalized spec payload |
| `payload_json` | TEXT | NOT NULL | Full `XauusdCentAccountSpec` JSON |
| `created_by` | TEXT | NOT NULL | Actor UID |
| `created_at` | TEXT | NOT NULL | ISO-8601 UTC timestamp |

### `emp012_datasets` — Versioned Normalized Trade & Candle Datasets
| Column | Type | Constraints | Description |
|---|---|---|---|
| `dataset_id` | TEXT | PRIMARY KEY | Unique dataset identifier |
| `name` | TEXT | NOT NULL | Dataset label |
| `version` | INTEGER | NOT NULL | Incremental dataset version per name |
| `strategy_id` | TEXT | NOT NULL | Linked strategy identifier (`EMP-005` reference) |
| `symbol` | TEXT | NOT NULL | Always `'XAUUSD'` |
| `timeframe` | TEXT | NOT NULL | `'M15' \| 'H1' \| 'H4'` |
| `data_scope` | TEXT | NOT NULL | `'BACKTEST' \| 'DEMO'` (never mixed) |
| `account_currency` | TEXT | NOT NULL | `'USC' \| 'USD'` |
| `spec_id` | TEXT | NOT NULL | Foreign reference to `emp012_specs.spec_id` |
| `initial_equity` | REAL | NOT NULL | Starting account equity in `account_currency` |
| `trade_count` | INTEGER | NOT NULL | Validated normalized trade count |
| `file_sha256` | TEXT | NOT NULL | SHA-256 hash of raw uploaded CSV/JSON source |
| `normalized_sha256` | TEXT | NOT NULL | SHA-256 hash of canonical normalized trades |
| `payload_json` | TEXT | NOT NULL | Full `QuantitativeDatasetRecord` JSON |
| `created_by` | TEXT | NOT NULL | Actor UID |
| `created_at` | TEXT | NOT NULL | ISO-8601 UTC timestamp |

### `emp012_jobs` — Asynchronous Simulation & Validation Jobs
| Column | Type | Constraints | Description |
|---|---|---|---|
| `job_id` | TEXT | PRIMARY KEY | Async job ID (`JOB_*`) |
| `job_type` | TEXT | NOT NULL | `'MONTE_CARLO' \| 'WALK_FORWARD' \| 'FULL_SUITE'` |
| `dataset_id` | TEXT | NOT NULL | Target dataset ID |
| `status` | TEXT | NOT NULL | `'QUEUED' \| 'RUNNING' \| 'COMPLETED' \| 'FAILED' \| 'CANCELLED'` |
| `progress_pct` | INTEGER | NOT NULL | Progress `[0..100]` |
| `seed` | INTEGER | NOT NULL | Reproducible PRNG seed |
| `payload_json` | TEXT | NOT NULL | Full `SimulationJobRecord` JSON (params, result, error) |
| `created_by` | TEXT | NOT NULL | Actor UID |
| `created_at` | TEXT | NOT NULL | ISO-8601 UTC timestamp |
| `updated_at` | TEXT | NOT NULL | ISO-8601 UTC timestamp |

### `emp012_gate_decisions` — Independent 16-Gate Approvals
| Column | Type | Constraints | Description |
|---|---|---|---|
| `gate_id` | TEXT | PK (composite w/ `dataset_id`) | `'GATE-01'` .. `'GATE-16'` |
| `dataset_id` | TEXT | PK (composite w/ `gate_id`) | Dataset evaluated |
| `decision` | TEXT | NOT NULL | `'APPROVED' \| 'REJECTED'` |
| `decided_by` | TEXT | NOT NULL | Actor UID (never `EMP-012`) |
| `decided_role` | TEXT | NOT NULL | `'MGR-003' \| 'MGR-004' \| 'CEO-001'` |
| `decision_note` | TEXT | NOT NULL | Rationale |
| `decided_at` | TEXT | NOT NULL | ISO-8601 UTC timestamp |

### `emp012_escalations`, `emp012_alerts`, `emp012_reports`
- `emp012_escalations`: Stores formal quantitative breach/warning escalations to `MGR-003`, `MGR-004`, and `CEO-001`.
- `emp012_alerts`: Stores rule-triggered tail/leakage/drift alerts (`SEVERITY`, `ACKNOWLEDGED`/`OPEN`).
- `emp012_reports`: Stores immutable hashed `ENG-030` evidence dossiers (`report_id`, `dataset_id`, `report_hash`, `payload_json`).

### `emp012_audit_logs` — Hash-Chained Immutable Audit Trail
| Column | Type | Constraints | Description |
|---|---|---|---|
| `sequence_no` | INTEGER | PRIMARY KEY AUTOINCREMENT | Monotonic strict sequence |
| `event_id` | TEXT | UNIQUE NOT NULL | Unique event ID |
| `actor_id` | TEXT | NOT NULL | Caller UID |
| `actor_role` | TEXT | NOT NULL | Institutional/EMP-012 role |
| `action` | TEXT | NOT NULL | Action key |
| `target_type` | TEXT | NOT NULL | `'DATASET' \| 'SPEC' \| 'GATE' \| 'JOB' \| 'PROHIBITION' \| 'REPORT' \| 'AUDIT'` |
| `target_id` | TEXT | NOT NULL | Resource ID |
| `outcome` | TEXT | NOT NULL | `'SUCCESS' \| 'BLOCKED' \| 'FAILED'` |
| `details_json` | TEXT | NOT NULL | Structured metadata |
| `previous_hash` | TEXT | NOT NULL | Previous event SHA-256 or `GENESIS_EMP012` |
| `event_hash` | TEXT | NOT NULL | SHA-256 of canonical event + `previous_hash` |
| `created_at` | TEXT | NOT NULL | ISO-8601 UTC timestamp |

Database triggers `trg_emp012_audit_no_update` and `trg_emp012_audit_no_delete` raise SQLite `ABORT` on any modification/deletion attempt.

---

## 2. Firestore Blueprint & Rules (`/firebase-blueprint.json`, `/firestore.rules`)

- `emp012_roles/{uid}` — Role registry managed exclusively by `CEO-001` / `MGR-003`.
- `emp012_specs/{specId}` — Verified XAUUSD Cent specs.
- `emp012_datasets/{datasetId}` — Dataset metadata snapshots synced by client metadata sync (`/src/firebase.ts`).
- `emp012_engine_runs/{runId}` — Persisted run summaries & hashes.
- `emp012_gate_decisions/{decisionId}` — Enforces separation of duties in Firestore rules: `decidedByUid == request.auth.uid && ownerUid != request.auth.uid` and strictly denies `EMP-012` role from approving gates.
- `emp012_reports/{reportId}`, `emp012_alerts/{alertId}`, `emp012_audit_logs/{eventId}` — Append-only / non-deletable governance records.
