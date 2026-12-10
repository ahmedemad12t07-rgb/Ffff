# EMP-013 REST API Documentation (`/api/v1/emp013/*`)

All endpoints enforce JWT session authentication (`requireAuth`) and 7-role RBAC permissions except `/bridge/webhook` (which enforces HMAC-SHA256 + anti-replay nonces within `+-60s`).

| Method | Path | Required Permission / Guard | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/emp013/health` | `READ_MONITOR` | Identity, mode, MT5 bridge health, chain integrity, engine counts |
| `GET` | `/api/v1/emp013/overview` | `READ_MONITOR` | Live full sweep across all 18 engines, orders, fills, incidents, halts, reports |
| `POST` | `/api/v1/emp013/execute-real-trade` | `requireAuth` (Always **403**) | Hard block (`ERR_REAL_TRADING_FORBIDDEN`) logged to immutable audit trail |
| `POST` | `/api/v1/emp013/mode` | `SWITCH_MODE` | Switch between `SIMULATION`, `PAPER`, `DEMO` (403 on `REAL_TRADING`, 409 if bridge unverified) |
| `POST` | `/api/v1/emp013/specs` | `REGISTER_CONTRACT_SPEC` | Register & hash verified `XAUUSD` Cent/Standard contract specs |
| `POST` | `/api/v1/emp013/orders/monitor` | `SUBMIT_MONITOR_TASK` | Atomic idempotency reservation + adapter execution + SL/TP + 5-way reconciliation |
| `POST` | `/api/v1/emp013/orders/:orderId/transition` | `TRANSITION_ORDER` | Enforces 12-state machine rules; rejects `SUBMITTED -> VERIFIED` & `UNKNOWN` resends |
| `POST` | `/api/v1/emp013/orders/:orderId/fills` | `INGEST_FILL` | Out-of-order safe, duplicate-ignored Fill Ledger ingestion with Decimal VWAP |
| `POST` | `/api/v1/emp013/reconcile` | `RUN_RECONCILIATION` | Execute 5-way reconciliation & `ENG-018` post-execution verification |
| `POST` | `/api/v1/emp013/halt/request` | `REQUEST_HALT` | Initiate `HALT_REQUESTED` |
| `POST` | `/api/v1/emp013/halt/apply` | `APPLY_HALT` | Apply halt -> `HALT_ACTIVE` or honest `HALT_FAILED` |
| `POST` | `/api/v1/emp013/halt/review` | `REVIEW_HALT` | Independent review -> `HALT_CLEARED` (blocks self-review) |
| `POST` | `/api/v1/emp013/halt/resume` | `RESUME_EXECUTION` | Resume execution -> `RESUMED` (403 if requester attempts self-resume) |
| `POST` | `/api/v1/emp013/incidents/:incidentId/resolve` | `RESOLVE_INCIDENT` | Resolve open execution incident & record evidence |
| `POST` | `/api/v1/emp013/bridge/probe` | `READ_MONITOR` | Live health probe against `MT5_BRIDGE_URL` |
| `POST` | `/api/v1/emp013/bridge/webhook` | HMAC-SHA256 + Nonce | Authenticated MT5 bridge webhook rejecting expired/replayed/invalid messages (401) |
| `POST` | `/api/v1/emp013/tests/run-35` | `RUN_ACCEPTANCE_TESTS` | Run official 35 acceptance checks (`TEST-001`..`TEST-035`) |
| `POST` | `/api/v1/emp013/reports/generate` | `GENERATE_REPORT` | Generate any of the 12 official execution reports with SHA-256 hash |
| `POST` | `/api/v1/emp013/evidence/correction` | `VERIFY_EVIDENCE` | Append immutable correction record referencing original evidence |
| `POST` | `/api/v1/emp013/integrations/:unitId/dispatch` | `GENERATE_REPORT` | Dispatch signed contract payload to `MGR-002`, `MGR-003`, `EMP-011`, `EMP-012`, `MGR-004`, `EMP-014`, `EMP-015`, or `CEO-001` |
| `GET` | `/api/v1/emp013/backup` | `MANAGE_SETTINGS_BACKUP` | Export signed backup snapshot |
| `POST` | `/api/v1/emp013/backup/verify` | `MANAGE_SETTINGS_BACKUP` | Verify snapshot, evidence chain, and audit chain integrity |
| `POST` | `/api/v1/emp013/explain` | `READ_MONITOR` | Summarize persisted verified SQLite state via `gemini-4-hydrogen` (`User-Agent: aistudio-build`) |
