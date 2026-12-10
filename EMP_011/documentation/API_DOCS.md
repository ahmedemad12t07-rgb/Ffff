# EMP-011 REST API v1 Documentation (`API_DOCS.md`)

OpenAPI 3.1 live schema served at `GET /api/v1/openapi.json`.

| Method | Endpoint | Purpose | RBAC / Auth |
| --- | --- | --- | --- |
| `GET` | `/api/v1/health` | SQLite, PostgreSQL, SHA-256 audit chain & MT5 bridge health | Authenticated |
| `GET` | `/api/v1/emp011/overview` | Full 25-engine evaluation, 23 gates, state snapshot | Authenticated |
| `GET` | `/api/v1/account` | Latest verified account & Cent verification result | Authenticated |
| `POST` | `/api/v1/account/snapshot` | Record verified account profile snapshot | `EMP-011` / `MGR-003` |
| `GET` | `/api/v1/broker/specifications` | List & active XAUUSD broker specification | Authenticated |
| `POST` | `/api/v1/broker/specifications/validate` | Validate & persist broker contract specs | `EMP-011` / `MGR-003` |
| `GET` | `/api/v1/risk-policy` | Active approved policy (`RISK_POLICY_NOT_CONFIGURED` if absent) | Authenticated |
| `POST` | `/api/v1/risk-policy` | Create DRAFT policy | **MGR-003 Only** |
| `POST` | `/api/v1/risk-policy/approve` | Approve DRAFT policy | **MGR-003 Only** |
| `POST` | `/api/v1/position-sizing/calculate` | Deterministic `Decimal.js` sizing + cross-check | Authenticated + Rate Limit |
| `POST` | `/api/v1/risk/pre-trade/validate` | 19-step fail-closed gate + idempotency + audit tx | Authenticated + Rate Limit |
| `GET` | `/api/v1/risk/decisions` | Decision ledger | Authenticated |
| `GET` | `/api/v1/risk/exposure` | Portfolio exposure & correlation status | Authenticated |
| `GET` | `/api/v1/margin/status` | Margin utilization & safety level | Authenticated |
| `GET` | `/api/v1/drawdown/status` | Daily / Total / Peak drawdown metrics | Authenticated |
| `POST` | `/api/v1/simulation/stress` | 9-scenario stress simulation | Authenticated |
| `POST` | `/api/v1/simulation/monte-carlo` | Seeded Monte Carlo drawdown & ruin simulation | Authenticated |
| `POST` | `/api/v1/emp011/emergency/halt` | Trigger Level 4 HALT | `EMP-011` / `MGR-003` |
| `POST` | `/api/v1/emp011/emergency/recover` | Approve recovery from HALT/CRITICAL | `MGR-003` (L2–4) / `CEO` (L5) |
| `POST` | `/api/v1/emp011/backtest/validate` | Validate CSV historical bars & gaps | `EMP-011` / `MGR-003` |
| `GET/POST` | `/api/v1/reports` | List / Generate 25 official institutional reports | Authenticated / `EMP-011` |
| `GET` | `/api/v1/audit/events` | Immutable audit log + hash-chain integrity check | Authenticated |
| `POST` | `/api/v1/integrations/account/import` | Read-only demo account import (rejects write flags) | `EMP-011` / `MGR-003` |
| `GET` | `/api/v1/integrations/status` | Status of 7 institutional contracts & bridges | Authenticated |
| `POST` | `/api/v1/emp011/tests/run` | Execute 82-case automated suite | Authenticated |
| `POST` | `/api/v1/emp011/execute-order` | **Explicit Prohibition Guard (`403 EMP011_EXECUTION_PROHIBITED`)** | Always 403 |
| `POST` | `/api/v1/emp011/explain` | Grounded Gemini explanation of an existing verified record | Authenticated |
