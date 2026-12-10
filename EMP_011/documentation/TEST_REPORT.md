# EMP-011 – Verified Automated Test Report (`TEST_REPORT.md`)

**Execution Timestamp (UTC):** 2026-12-09T10:15:26Z  
**Software Version:** 4.0.0 (`F-v4.0.0`)  

## 1. Vitest Execution Evidence
- **Command:** `npx vitest run EMP_011/tests/emp011.test.ts`
- **Test Files:** `1 passed (1)`
- **Total Vitest Specs:** `88 passed (88)` (`0 failed`)
- **Duration:** `1.61s` (`tests: 235ms`)
- **Breakdown:**
  - `T001`–`T075` (75 institutional unit, integration, regression, and security test cases): **75 PASS / 0 FAIL / 0 BLOCKED**
  - `PROP-001`–`PROP-007` (7 `fast-check` property-based mathematical invariant tests): **7 PASS / 0 FAIL**
  - Suite threshold assertion (`>= 75` cases, `0` failed): **1 PASS**
  - `HTTP-01`–`HTTP-05` (Express HTTP `401` unauthenticated, `200` `/api/v1/health`, `403 EMP011_EXECUTION_PROHIBITED`, `403 EMP011_POLICY_AUTHORITY_DENIED`, fail-closed unverified pre-trade gate): **5 PASS**

## 2. Live Runtime API Verification Evidence (`http://127.0.0.1:3000`)
- `GET /api/v1/account` (no Bearer token): `HTTP 401`
- `GET /api/v1/health` (authenticated): `HTTP 200` · `employee: "EMP-011"`, `sqlite: "ACTIVE"`, `postgres: "BLOCKED (NO_VALID_PROJECT)"`, `auditValid: true`
- `GET /api/v1/emp011/overview`: `HTTP 200` · `operationalStatus: "NOT_ESTABLISHED"`, `enginesCount: 25`, `formulasCount: 28`, `reportsCatalogCount: 25`, `gatesCount: 23`, `contractsCount: 7`, `protectionLevelsCount: 5`
- `POST /api/v1/emp011/execute-order`: `HTTP 403 EMP011_EXECUTION_PROHIBITED`
- `POST /api/v1/risk/pre-trade/validate` (initial unconfigured state): `HTTP 200 REQUEST_MORE_DATA` (`RISK_POLICY_NOT_CONFIGURED`, `ACCOUNT_DATA_MISSING`, `BROKER_SPEC_MISSING`, `MISSING_MARKET_DATA`)
- `POST /api/v1/emp011/tests/run`: `HTTP 200` · `{ total: 82, passed: 82, failed: 0, blocked: 0 }`

## 3. Typecheck & Production Build Evidence
- `npm run lint` (`tsc --noEmit`): **Exited 0 (0 errors)**
- `npm run build` (`vite build`): **Succeeded**
