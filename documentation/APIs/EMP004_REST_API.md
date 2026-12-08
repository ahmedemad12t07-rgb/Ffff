# EMP-004 TITAN SUPREME — REST API Reference (`/api/emp004/*`)

All endpoints require Bearer JWT session authentication (`requireAuth`). Privileged endpoints enforce server-side RBAC (`requireRole`).

| Method | Endpoint | Allowed Roles | Description |
|---|---|---|---|
| `GET` | `/api/emp004/state` | Any authenticated | Full EMP-004 dashboard state (datasets, formulas, indicators, sources, reports, gates, tests, settings, audit chain). |
| `POST` | `/api/emp004/datasets/import` | `EMP004_WRITE_ROLES` | Import & persist XAUUSD CSV/JSON OHLC bars (`422` if fail-closed blocked). |
| `POST` | `/api/emp004/datasets/validate` | `EMP004_WRITE_ROLES` | Dry-run data validation without persisting. |
| `POST` | `/api/emp004/datasets/fixture` | `EMP004_WRITE_ROLES` | Generate deterministic synthetic `SQLITE_RESEARCH_FIXTURES` sample (explicitly tagged non-real). |
| `GET` | `/api/emp004/datasets/:id/analysis` | Any authenticated | Full time-series calculation across SMA/EMA/WMA/HMA, Momentum, Volatility, ADX, Stats, Regimes, Dependency, Reliability. |
| `PATCH` | `/api/emp004/indicators/:id/status` | `EMP004_WRITE_ROLES` (`VALIDATED`: `AUDITOR`/`SUPER ADMIN` only) | Update indicator lifecycle status (`403` on non-auditor `VALIDATED`). |
| `POST` | `/api/emp004/mtf/sync` | `EMP004_WRITE_ROLES` | Point-in-time As-Of join across `H4`, `H1`, `M15` preserving disagreements. |
| `POST` | `/api/emp004/research/experiments` | `EMP004_WRITE_ROLES` | Execute chronological 60/20/20 purged/embargoed nested WF experiment + BH FDR + SHA-256 hash. |
| `POST` | `/api/emp004/research/ground-truth` | Non-`EMP_004` write roles (`403` for `EMP_004`) | Independent ground-truth labeling with self-labeling prevention. |
| `POST` | `/api/emp004/calibration/evaluate` | `EMP004_WRITE_ROLES` | Evaluate Platt / Isotonic calibration (`INSUFFICIENT DATA` if `N<30` or train leakage). |
| `POST` | `/api/emp004/monitoring/run` | `EMP004_WRITE_ROLES` | Evaluate drift, shock count, latency, and operational state. |
| `POST` | `/api/emp004/reports/generate` | `EMP004_WRITE_ROLES` | Generate any of the 10 mandatory EMP-004 report types with SHA-256 hash. |
| `GET` | `/api/emp004/reports/:id/export.csv` | Any authenticated | Export report with CSV formula-injection neutralization. |
| `POST` | `/api/emp004/changes` | `EMP004_WRITE_ROLES` | Submit change request (`PENDING_REVIEW`). |
| `PATCH` | `/api/emp004/changes/:id/review` | `AUDITOR` / `SUPER ADMIN` (`403` otherwise + blocks requester) | Independent MGR-004 change approval/rejection. |
| `POST` | `/api/emp004/integrations/:consumerId/dispatch` | `EMP004_WRITE_ROLES` | Build 15-field contract packet (`EMP-001`..`EMP-007`, `MGR-001/003/004`, `CEO-001`). |
| `POST` | `/api/emp004/sources/:sourceId/probe` | `EMP004_WRITE_ROLES` | Inspect live source environment configuration honestly without spoofing connections. |
| `PUT` | `/api/emp004/settings` | `MGR_001`/`DIRECTOR`/`CEO`/`AUDITOR`/`SUPER ADMIN` (`403` otherwise) | Update versioned indicator parameters & pause flags (`PAR-*` history). |
| `POST` | `/api/emp004/gates/evaluate` | `AUDITOR` / `SUPER ADMIN` (`403` otherwise) | Evaluate `GATE-001..GATE-020` against executed test suite & audit chain. |
| `POST` | `/api/emp004/tests/run` | `EMP004_WRITE_ROLES` | Execute automated suite `TEST-001..TEST-055`. |
| `POST` | `/api/emp004/execute-order` | Any authenticated -> **Always `403`** | Hard Zero Trade Execution Mandate Guard (`ERR_ZERO_EXECUTION_VIOLATION`). |
