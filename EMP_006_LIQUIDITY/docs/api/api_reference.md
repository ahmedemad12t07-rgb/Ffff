# EMP-006 REST API Reference (`/api/emp006/*`)

- `GET /api/emp006/overview`: Identity, mandate guards, active config, datasets, model versions, adapter/worker status, audit chain health.
- `POST /api/emp006/execute-order`: **HARDCODED `403 EMP006_NO_LIVE_TRADING_AUTHORITY`** — Real trading is strictly prohibited.
- `POST /api/emp006/datasets/ingest`: CSV/JSON XAUUSD ingestion (max 2.5MB CSV), configurable column mapping, strict validation without silent repair, SHA-256 deduplication.
- `POST /api/emp006/datasets/demo`: Explicit `SYNTHETIC DEMO DATA` XAUUSD generator (`isSyntheticDemo=true`).
- `GET /api/emp006/datasets` & `GET /api/emp006/datasets/:datasetId`: List & inspect datasets.
- `POST /api/emp006/analyze/:datasetId` & `GET /api/emp006/analyze/:datasetId`: Run/read Units 01–05 liquidity levels, events, behaviors, microstructure.
- `POST /api/emp006/mtf/align`: Cross-timeframe H4/H1/M15 deduplicated confluence & conflict detection.
- `POST /api/emp006/replay/:datasetId`: `ONLINE` (causal `availabilityBarIndex <= cursor`) vs `RETROSPECTIVE` historical replay.
- `POST /api/emp006/validate/:datasetId` & `GET /api/emp006/validations`: Unit 06 statistical validation suite.
- `POST /api/emp006/backtest/:datasetId`: Deterministic research-only historical simulation.
- `GET/POST /api/emp006/versions`, `POST /api/emp006/versions/:versionId/review`, `GET /api/emp006/versions/compare`: Version control with separation-of-duties auditor enforcement.
- `POST /api/emp006/reports/:datasetId`, `GET /api/emp006/reports/:reportId/export/csv`, `GET /api/emp006/reports/:reportId/export/pdf`, `POST /api/emp006/reports/:reportId/explain`: 15-section institutional reports & exports.
- `POST /api/emp006/contracts/dispatch`, `POST /api/emp006/contracts/import`, `GET /api/emp006/contracts`: 11 institutional contracts.
- `GET /api/emp006/audit`, `POST /api/emp006/rbac/assign`, `POST /api/emp006/tests/run`: Audit chain, RBAC management, and 58-test runner.
