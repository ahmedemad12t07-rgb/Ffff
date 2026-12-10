# EMP-011 Security Architecture & Governance (`SECURITY.md`)

1. **Zero Broker Execution Authority**:
   - No live or demo broker execution adapter exists inside EMP-011.
   - `POST /api/v1/emp011/execute-order` and any read-only import payload attempting execution (`executeOrder`, `LIVE_EXECUTION`, `placeOrder`) are unconditionally blocked with `HTTP 403 EMP011_EXECUTION_PROHIBITED` and appended to the immutable audit trail.
2. **Role-Based Access Control (RBAC)**:
   - Every `/api/v1/*` endpoint requires HMAC-verified session authentication (`401` on invalid/missing token).
   - Risk policy creation & approval is restricted exclusively to `MGR-003` (`OWNER`/`MANAGER` mapped only where authorized; non-authorized employees receive `403 EMP011_POLICY_AUTHORITY_DENIED`).
   - Level 5 Critical Escalation recovery requires `CEO-001` approval.
3. **Immutable SHA-256 Hash-Chained Audit Log**:
   - Every audit entry computes `recordHash = SHA256(prevHash + payload)`.
   - Database triggers in both PostgreSQL DDL (`001_emp011_initial.sql`) and SQLite (`sqliteStore.ts`) strictly block `UPDATE` and `DELETE` on `emp011_audit_events`.
4. **Input & Rate Protection**:
   - Strict Zod validation on all request payloads (`400 VALIDATION_ERROR`).
   - Sliding-window rate limiting (`60 req/min/actor`, `429 RATE_LIMIT_EXCEEDED`).
   - Idempotency keys (`idempotency_key`) prevent duplicate trade decision emissions.
   - All secrets are loaded exclusively from environment variables (`process.env.MT5_BRIDGE_URL`, `process.env.DATABASE_URL`, `process.env.GEMINI_API_KEY`); zero hardcoded credentials exist in source files.
