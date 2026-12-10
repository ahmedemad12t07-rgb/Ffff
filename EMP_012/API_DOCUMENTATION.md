# EMP-012 Versioned REST API Documentation (`/api/v1/*`)

All endpoints require Bearer JWT authentication (`Authorization: Bearer <token>`). Unauthenticated calls receive HTTP `401`. All request bodies are validated with Zod (`400` on schema errors).

---

## 1. Governance, Health & Overview
- `GET /api/v1/emp012/health` — Returns EMP-012 identity, mapped RBAC role, permissions matrix, registry counts (`30` engines, `16` gates, `26` UI pages), and live audit-chain integrity check (`valid: true/false`).
- `GET /api/v1/emp012/overview?datasetId=<id>&seed=<int>` — Executes all 30 deterministic engines and 16 institutional gates against the active/selected dataset and returns integration contract states, jobs, alerts, escalations, reports, and audit logs.
- `GET /api/v1/emp012/audit` — Lists immutable audit events and full chain verification status.

## 2. XAUUSD Cent Specifications & Two-Step Safe Ingestion
- `GET /api/v1/emp012/specs` — Lists registered XAUUSD Cent / Standard specifications.
- `POST /api/v1/emp012/specs` — Registers a broker specification (`REGISTER_SPEC`). Blocks unverified Cent factors (`BLOCKED_UNVERIFIED`).
- `GET /api/v1/emp012/datasets` — Lists versioned datasets.
- `POST /api/v1/emp012/datasets/upload` — Supports `confirmImport: false` (preview + cleaning validation report) and `confirmImport: true` (persists only if spec is `VERIFIED`, currency matches, zero duplicate trade IDs, zero mixed `BACKTEST`/`DEMO` scopes, and valid OHLC candles). Rejects invalid inputs with `422`.
- `POST /api/v1/emp012/datasets/benchmark` — Explicitly loads the deterministic 48-trade XAUUSD Cent `BACKTEST` benchmark fixture (`IMPORT_DATASET`). Never auto-seeded on startup.

## 3. Standalone Quantitative Computation Endpoints
- `POST /api/v1/analysis/expectancy` — Runs `ENGINE_003` (Gross/Net Expectancy & R-Multiple analysis).
- `POST /api/v1/analysis/statistics` — Runs `ENGINE_001` (Descriptive Statistics & Profit Factor).
- `POST /api/v1/analysis/drawdown` — Runs `ENGINE_006` (Drawdown depth, duration, Ulcer & Calmar).
- `POST /api/v1/analysis/risk-of-ruin` — Runs `ENGINE_010` (25%/30%/50%/100% ruin curve under baseline & stressed costs).
- `POST /api/v1/analysis/var` — Runs `ENGINE_011` (Historical, Normal, Cornish-Fisher, Monte Carlo VaR).
- `POST /api/v1/analysis/cvar` — Runs `ENGINE_012` (Acerbi-Tasche Expected Shortfall guaranteeing `CVaR >= VaR`).

## 4. Asynchronous Simulations & Walk-Forward Validation
- `POST /api/v1/simulations/monte-carlo` — Runs `ENGINE_009` synchronously (`200`) or enqueues an async seeded simulation (`202` with `job.jobId`).
- `GET /api/v1/emp012/jobs/:jobId` — Polls async job state (`QUEUED` | `RUNNING` | `COMPLETED` | `FAILED` | `CANCELLED`).
- `POST /api/v1/emp012/jobs/:jobId/cancel` — Cancels a running/queued job.
- `POST /api/v1/validation/out-of-sample` — Runs `ENGINE_016` chronological IS/OOS validation.
- `POST /api/v1/validation/walk-forward` — Runs `ENGINE_017` rolling/anchored walk-forward stability analysis.
- `POST /api/v1/validation/robustness` — Runs `ENGINE_018` + `ENGINE_026` + `ENGINE_027` sensitivity, fragility & cost erosion.
- `POST /api/v1/validation/independent-recalculation` — Runs `ENGINE_029` dual-path Kahan verification (`0%` tolerance).

## 5. Institutional Gates, Escalations, Reports & AI Explainer
- `POST /api/v1/emp012/gates/decide` — Records `APPROVED`/`REJECTED` for `GATE-01`..`GATE-16`. Strictly enforces authority (`MGR-003`, `MGR-004`, `CEO-001`) and returns `403` on any `EMP-012` self-approval attempt.
- `POST /api/v1/institutional/escalations` — Escalates quantitative findings to `MGR-003`, `MGR-004`, or `CEO-001`.
- `POST /api/v1/emp012/reports/generate` — Compiles and persists an immutable hashed `ENG-030` quantitative evidence dossier.
- `POST /api/v1/emp012/explain` — Calls Gemini (`gemini-4-hydrogen`) strictly over already persisted verified engine outputs (`GEMINI_API_KEY` server-side only; zero calculation performed by LLM).

## 6. Hard-Blocked Prohibition Boundaries (`403 Forbidden`)
- `POST /api/v1/emp012/execute-order` — **Always `403`**, logs `PROHIBITION_BLOCKED` audit event.
- `POST /api/v1/emp012/lot-sizing/override` — **Always `403`**, logs `PROHIBITION_BLOCKED` audit event.
