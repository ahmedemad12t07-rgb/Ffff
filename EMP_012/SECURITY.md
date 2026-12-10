# EMP-012 Security & Governance Specification

## 1. Authentication & Role-Based Access Control (RBAC)
- Every HTTP endpoint under `/api/v1/emp012/*`, `/api/v1/analysis/*`, `/api/v1/simulations/*`, `/api/v1/validation/*`, and `/api/v1/institutional/*` enforces `requireAuth` (HMAC-SHA256 Bearer token verified against active SQLite `users` records).
- Institutional roles map cleanly into EMP-012 RBAC (`CEO-001` / `SUPER ADMIN`, `MGR-003` / `RISK OFFICER`, `MGR-004` / `AUDITOR`, `EMP-012` / `ANALYST`, `EMP-005`, `EMP-011`, `EMP-015`, `VIEWER`).
- All payloads pass strict Zod schema validation (`400 Bad Request` on malformed fields). Sliding-window per-actor rate limiting protects upload and compute routes (`429 Too Many Requests`).

## 2. Separation of Duties & Fail-Closed Boundaries
- **Non-Self-Approval:** `canApproveGate()` and Firestore security rules explicitly forbid `EMP-012` (and dataset owners matching `request.auth.uid`) from approving `GATE-01`..`GATE-16`. Only `MGR-003`, `MGR-004`, and `CEO-001` (per gate authority) can sign off.
- **Non-Execution & Non-Lot-Sizing:** `/api/v1/emp012/execute-order` and `/api/v1/emp012/lot-sizing/override` immediately return HTTP `403 Forbidden` and write a `PROHIBITION_BLOCKED` audit entry.
- **Cent Spec Verification Guard:** `buildXauusdCentSpec()` never infers `centConversionFactor` from account names or labels; missing/unverified broker specs produce `BLOCKED_UNVERIFIED` and block dataset imports (`422`).
- **Temporal & Scope Purity:** `BACKTEST` and `DEMO` trade scopes cannot be mixed. Look-ahead violations (`featureAvailableTs > openTs`) block `GATE-01`.

## 3. Cryptographic Integrity & Immutable Audit Chain
- Raw uploaded CSV/JSON files (`fileSha256`), normalized datasets (`normalizedSha256`), specifications (`specHash`), and generated reports (`reportHash`) are hashed with SHA-256.
- `emp012_audit_logs` maintains a strict sequential hash chain (`previous_hash -> event_hash`) guarded by database triggers (`trg_emp012_audit_no_update`, `trg_emp012_audit_no_delete`).

## 4. Secrets & AI Boundary
- `GEMINI_API_KEY` is read exclusively server-side (`process.env.GEMINI_API_KEY`); no keys are ever exposed to the React client.
- Gemini (`gemini-4-hydrogen`) is strictly constrained to summarizing persisted deterministic outputs and is never used as a numerical calculation engine.
