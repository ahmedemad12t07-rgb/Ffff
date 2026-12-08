# EMP-003 REST API Specification (`/api/v1/*`)

All endpoints require Bearer JWT/HMAC authentication (`Authorization: Bearer <token>`). No order execution endpoints exist (`403` / `404` enforced).

| Method | Path | Min Role / Permission | Description |
|---|---|---|---|
| `GET` | `/api/v1/state` | Any authenticated (`VIEWER`+) | Full hydrated workspace state |
| `POST` | `/api/v1/datasets/import` | `EMP_003`/`ANALYST`/`MGR_001`/`CEO` | Import CSV or JSON OHLC dataset & run quality + Wilder ATR(14) |
| `POST` | `/api/v1/datasets/validate` | `EMP_003`/`ANALYST`/`MGR_001`/`CEO` | Validate raw OHLC rows without persisting |
| `POST` | `/api/v1/datasets/fixture` | `EMP_003`/`ANALYST`/`MGR_001`/`CEO` | Generate explicit `SIMULATED_RESEARCH` dataset |
| `GET` | `/api/v1/datasets` | Any authenticated | List persisted datasets & versions |
| `POST` | `/api/v1/zones/discover` | `EMP_003`/`ANALYST`/`MGR_001`/`CEO` | Run causal zone discovery + lifecycle + immutable versioning |
| `GET` | `/api/v1/zones` | Any authenticated | Query persisted zones (with dataset/timeframe/state filters) |
| `GET` | `/api/v1/zones/:id` | Any authenticated | Zone detail, reactions, breakouts, retests, candles |
| `GET` | `/api/v1/zones/:id/history` | Any authenticated | Immutable `emp003_zone_versions` timeline |
| `POST` | `/api/v1/mtf/sync` | `EMP_003`/`ANALYST`/`MGR_001`/`CEO` | Causal H4/H1/M15 synchronization preserving conflicts |
| `POST` | `/api/v1/research/experiments` | `EMP_003`/`ANALYST`/`MGR_001`/`CEO` | Run seeded quantitative experiment + 5-target calibration |
| `POST` | `/api/v1/research/validate` | `EMP_003`/`ANALYST`/`MGR_001`/`CEO` | Execute chronological 60/20/20 purged walk-forward validation |
| `GET` | `/api/v1/research/results` | Any authenticated | List experiments, split runs, models & calibrations |
| `POST` | `/api/v1/research/ground-truth` | Non-`EMP_003` (`MGR_001`/`AUDITOR`/`ANALYST`/`CEO`) | Independent ground-truth labeling (`EMP_003` blocked) |
| `POST` | `/api/v1/reports/generate` | `EMP_003`/`ANALYST`/`MGR_001`/`CEO` | Generate 38-field `EMP-003 ZONE INTELLIGENCE REPORT` |
| `GET` | `/api/v1/reports/:id` | Any authenticated | Fetch immutable report JSON |
| `GET` | `/api/v1/reports/:id/export.csv` | Any authenticated | Sanitized CSV download (formula-injection safe) |
| `POST` | `/api/v1/reports/:id/explain` | `EMP_003`/`ANALYST`/`MGR_001`/`CEO` | Controlled Gemini `@google/genai` DB-cited explanation |
| `GET` | `/api/v1/capabilities` | Any authenticated | Capability Reality Ledger (`CAP-01..CAP-18`) |
| `PATCH` | `/api/v1/capabilities/:id/approve` | `AUDITOR` only (`MGR-004`) | Independent approval/rejection/block (`EMP_003` blocked `403`) |
| `GET` | `/api/v1/audit-logs` | Any authenticated | Immutable SHA-256 audit logs + chain integrity verification |
| `POST` | `/api/v1/integrations/ingest` | `EMP_003`/`MGR_001`/`AUDITOR`/`CEO` | Validate & ingest peer contract (`EMP-001/002/004/006/010`) |
| `POST` | `/api/v1/sources/probe/:sourceId` | `EMP_003`/`MGR_001`/`AUDITOR`/`CEO` | Verify honest data-source readiness (`CONNECTED_LOCAL` vs `PENDING`) |
| `PUT` | `/api/v1/settings` | `MGR_001`/`DIRECTOR`/`CEO`/`AUDITOR` | Update config thresholds or `pipelinePaused` state |
| `POST` | `/api/v1/tests/run` | `EMP_003`/`MGR_001`/`AUDITOR`/`CEO` | Execute SAVEPOINT-isolated `T01..T35` suite |
