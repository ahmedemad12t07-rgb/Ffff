# RBAC Authorization & Threat Model (`EMP-003 TITAN SUPREME`)

## Role Matrix (Server-Side Enforced)
1. `VIEWER`: Read-only access to `/api/v1/*` (`GET` endpoints & sanitized CSV export).
2. `EMP_003` / `ANALYST`: Dataset import/validation, zone discovery, MTF sync, research experiments, report generation & Gemini explanation. Strictly blocked from Ground Truth labeling (`403`), Capability Approval (`403`), Settings/Pause mutations (`403`), and Trade Execution (`403`/`404`).
3. `MGR_001` / `DIRECTOR` / `CEO` / `SUPER ADMIN`: Operational governance, settings/thresholds, pipeline pause toggle, and Ground Truth oversight. Blocked from independent capability approval (`AUDITOR`-only).
4. `AUDITOR` (`MGR-004`): Independent Capability Reality Ledger approval/rejection (`PATCH /api/v1/capabilities/:id/approve`), audit verification, and Ground Truth adjudication.

## Threat Mitigations
- **Zero Trade Execution**: No order placement, broker execution, or lot sizing routes exist; `/api/v1/execute-order` returns `403 ERR_ZERO_EXECUTION_VIOLATION` and logs to the immutable audit trail.
- **CSV Formula Injection**: All exported CSV cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` are prefixed with `'`.
- **Tamper-Evident Audit**: `emp003_audit_logs` chains `prev_hash -> record_hash` via SHA-256 and blocks `UPDATE`/`DELETE` at the database engine trigger level.
- **Prompt Injection Defense**: Gemini explanations pass strictly serialized verified SQLite records with schema-enforced JSON output and DB record ID citation verification.
