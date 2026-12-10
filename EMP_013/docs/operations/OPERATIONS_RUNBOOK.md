# EMP-013 Operations Runbook (Setup, Security, Recovery & Deployment)

## 1. Environment Variables (`.env.example`)
- `GEMINI_API_KEY` — Optional server-side key for `POST /api/v1/emp013/explain` (`gemini-4-hydrogen`). Deterministic monitoring works 100% independently if unset.
- `MT5_BRIDGE_URL` — External MetaTrader 5 Demo Bridge HTTPS endpoint. **If unset or unreachable, `DEMO` mode remains locked (`HTTP 409`)**.
- `EMP013_MT5_BRIDGE_HMAC_SECRET` — Server-only HMAC-SHA256 shared secret for `/api/v1/emp013/bridge/webhook` signature verification & `+-60s` replay protection.

## 2. Build, Verification & Startup
- Install dependencies: `npm install`
- Run EMP-013 automated tests: `npx vitest run EMP_013/tests/emp013.acceptance_and_security.test.ts`
- Typecheck & lint: `npm run lint` (`tsc --noEmit`) & `npx eslint firestore.rules`
- Production build: `npm run build`
- Start full-stack server on port `3000`: `npm start` (`tsx server.ts` / `node server.ts`)

## 3. HALT & Recovery Protocol
1. Any critical incident (`MISSING_SL`, `UNKNOWN_ORDER`, `DUPLICATE_ORDER`, `BROKER_STATE_MISMATCH`) triggers `HALT_REQUESTED` -> `HALT_ACTIVE` (or `HALT_FAILED` if external gateway cannot confirm).
2. All new order submissions are strictly rejected (`HTTP 409 ERR_EXECUTION_HALTED`) until cleared.
3. Requester/monitor **cannot self-resume** (`HTTP 403 ERR_SEPARATION_OF_DUTIES`). Recovery requires `POST /api/v1/emp013/halt/review` by `INDEPENDENT_AUDITOR` (`MGR-004`) / `RISK_MANAGER` / `CEO`, followed by `POST /api/v1/emp013/halt/resume`.

## 4. Security Controls
- Server-side JWT + SQLite user verification (`requireAuth`) and 7-role RBAC enforcement on every endpoint.
- Real trading endpoints permanently return `HTTP 403 ERR_REAL_TRADING_FORBIDDEN`.
- Append-only SQLite triggers prevent `UPDATE`/`DELETE` on `emp013_evidence_records` and `emp013_audit_logs`.
- Rate limiting (`150 req/min/actor`), Zod schema validation, and external broker string sanitization (`sanitizeExternalBrokerText`).
