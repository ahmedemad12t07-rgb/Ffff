# EMP-012 Changelog

## [3.0.0] - 2026-12-09
### Added
- Complete `EMP_012` directory architecture with identity, constants, canonical types, `Decimal.js` math library, and Zod schemas.
- All 30 deterministic quantitative engines (`ENGINE_001`–`ENGINE_030`) plus unified `registry.ts` and 16-gate evaluator (`GATE-01`–`GATE-16`).
- Two-step dataset preview/confirm ingestion service enforcing XAUUSD Cent verification, duplicate trade rejection, OHLC validation, and strict `BACKTEST` vs `DEMO` scope isolation.
- Durable SQLite repository (`emp012_specs`, `emp012_datasets`, `emp012_jobs`, `emp012_gate_decisions`, `emp012_escalations`, `emp012_alerts`, `emp012_reports`, `emp012_audit_logs`) with append-only hash-chain triggers.
- Versioned REST API (`/api/v1/emp012/*` and domain `/api/v1/*` routes) with RBAC, rate limiting, async job runner, `403` prohibition endpoints, and Gemini `gemini-4-hydrogen` verified-record explainer.
- Firestore blueprint & RBAC security rules (`/firebase-blueprint.json`, `/firestore.rules`, `/src/firebase.ts`) deployed via `deploy_firebase`.
- Full 26-page React quantitative workbench integrated into `/src/pages/Emp012Page.tsx` and `/src/App.tsx`.
- Automated Vitest suites (`emp012.engines.test.ts`, `emp012.governance_and_api.test.ts`) and institutional documentation pack (`README.md`, `ARCHITECTURE.md`, `DATA_DICTIONARY.md`, `API_DOCUMENTATION.md`, `TEST_REPORT.md`, `IMPLEMENTATION_STATUS.md`, `SECURITY.md`, `CHANGELOG.md`).

### Fixed
- Resolved relative ingestion import path in `EMP_012/database/repositories/sqliteEmp012Repo.ts`.
- Ensured `previewAndValidateDataset()` detects mixed `BACKTEST`/`DEMO` scopes even when combined with currency mismatch rows.
- Extended institutional role mapping (`SUPER ADMIN`, `RISK OFFICER`, `AUDITOR`, `ANALYST`) in `EMP_012/services/governance/rbac.ts`.
