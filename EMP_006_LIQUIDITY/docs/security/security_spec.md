# EMP-006 – TITAN LIQUIDITY SUPREME Security Specification

## 1. Access Control & RBAC Matrix
| Role | Datasets & Levels (Write) | Events (State Transition) | Model Versions (Create) | Model Versions (Approve/Reject) | Reports (Write) | Role Assignment | Live Order Submission |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `INSTITUTION_ADMIN` | Allow | Allow | Allow | Allow | Allow | Allow | **DENY (403)** |
| `EMPLOYEE_006` | Allow | Allow (valid state path only) | Allow (`PENDING_AUDIT` only) | **DENY (Separation of Duties)** | Allow | **DENY** | **DENY (403)** |
| `AUDITOR` | Read-only | Read-only | Read-only | Allow (if `ownerUid != auth.uid`) | Read-only | Read-only | **DENY (403)** |
| `READ_ONLY_REVIEWER` | Read-only | Read-only | Read-only | **DENY** | Read-only | **DENY** | **DENY (403)** |

## 2. Hardening Guarantees (Eight Pillars & Dirty Dozen Defenses)
1. **Default-Deny Safety Net**: Any unmatched path returns `false`.
2. **Verified Email Gate**: Every non-connection read/write requires `request.auth != null && request.auth.token.email_verified == true`.
3. **Anti-Spoof Ownership & Actor Binding**: Document creation enforces `incoming().ownerUid == request.auth.uid` (or `actorUid == request.auth.uid` for audit logs).
4. **Shadow Field Protection**: Every validator enforces strict `keys().hasAll(...)` and `keys().hasOnly(...)` whitelists.
5. **Immutable Records**: `emp006_datasets`, `emp006_levels`, `emp006_validation_runs`, `emp006_reports`, `emp006_audit_logs` forbid `update` and `delete`. SQLite mirrors this with `BEFORE UPDATE` / `BEFORE DELETE` `ABORT` triggers.
6. **Monotonic State Machine on `emp006_events`**: Only `OBSERVED -> CANDIDATE|INVALIDATED|EXPIRED|UNVERIFIABLE` and `CANDIDATE -> CONFIRMED|INVALIDATED|EXPIRED|UNVERIFIABLE` transitions are permitted. Terminal states (`CONFIRMED`, `INVALIDATED`, `EXPIRED`, `UNVERIFIABLE`) cannot transition further.
7. **Separation of Duties**: An `EMPLOYEE_006` analyst cannot approve their own `emp006_model_versions` proposal (`isEmp006Auditor() && incoming().ownerUid != request.auth.uid`).
8. **Zero Live Trading Authority**: `POST /api/emp006/execute-order` is hardcoded to return `HTTP 403 EMP006_NO_LIVE_TRADING_AUTHORITY`.
9. **Path Confinement & Bounded Upload**: Artifacts under `EMP_006_LIQUIDITY/storage/` are path-confined with `path.resolve` prefix checks; CSV ingestion rejects bodies > 2.5 MB.
