# EMP-013 Test Report — Verified Execution Evidence

- **Generated**: 2026-12-09 (Session Verified Execution)
- **Vitest Command**: `npx vitest run EMP_013/tests/emp013.acceptance_and_security.test.ts`
  - **Result**: `1 passed (5 tests) | 852ms | Exit code 0`
- **Live Server Official 35-Test Acceptance Suite (`POST /api/v1/emp013/tests/run-35`)**:
  - **Run ID**: `TRUN13_1796820252925_D8EF`
  - **Passed**: `35 / 35 (100%)`
  - **Coverage**: `TEST-001`..`TEST-035` spanning UNIT (`Decimal.js` slippage/spread/weighted fill math, contract specs, state transitions), INTEGRATION (5-way reconciliation, atomic reservation, 18-engine sweep, 12 reports), SECURITY (401/403 RBAC, `REAL_TRADING` block, HALT separation of duties, HMAC replay protection, immutable SQLite triggers), ADVERSARIAL (missing SL auto-HALT, out-of-order fills, duplicate HTTP `Promise.all` concurrency lock), and RECOVERY (`UNKNOWN` disconnect quarantine & post-reconnect reconciliation gate).
- **TypeScript & Build Verification**:
  - `tsc --noEmit` (`npm run lint`): `Linting completed successfully (exit code 0)`
  - `npm run build` (`compile_applet`): `Build succeeded - the applet is compiled`
  - `npx eslint firestore.rules`: `exit code 0 (0 errors)` + deployed via `fax.DeployRules`
- **Live Dev Server Probe (`http://127.0.0.1:3000`)**:
  - Unauthenticated `/api/v1/emp013/health` -> `HTTP 401`
  - Authenticated `/api/v1/emp013/health` -> `HTTP 200` (`engines: 18, reports: 12, pages: 18, tests: 35, realBlocked: true`)
  - `POST /api/v1/emp013/execute-real-trade` -> `HTTP 403`
  - `POST /api/v1/emp013/mode` (`REAL_TRADING`) -> `HTTP 403`
  - `POST /api/v1/emp013/bridge/probe` -> `HTTP 200` (`brokerStatus: DISCONNECTED` — no live external MT5 bridge configured/reachable)
