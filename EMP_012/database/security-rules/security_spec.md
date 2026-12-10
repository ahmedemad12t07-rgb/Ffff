# EMP-012 Firestore Security Specification

## 1. Roles & Separation of Duties
- `INSTITUTION_ADMIN` / `CEO-001` / `MGR-003`: Can assign `emp012_roles`, approve `MGR-003` / `CEO-001` gates.
- `MGR-004` (`AUDITOR`): Can approve audit/recalculation/OOS gates (`GATE-01`, `GATE-10`..`GATE-14`) ONLY when `ownerUid != request.auth.uid` (strict separation of duties).
- `EMP-012` (`OPERATOR`): Can create `emp012_specs`, `emp012_datasets`, `emp012_engine_runs`, `emp012_reports`, `emp012_alerts`, and append `emp012_audit_logs`. Strictly **blocked** from approving any `emp012_gate_decisions` or modifying risk limits.
- `READ_ONLY_REVIEWER`: Read-only access to approved/verified metadata.

## 2. Collection Access & Immutability Matrix
| Collection | Create | Update | Delete | Read/List |
|---|---|---|---|---|
| `emp012_roles/{userId}` | Admin only | Admin only (role/assignedBy/updatedAt) | `false` | Self / Admin / Auditor |
| `emp012_specs/{specId}` | Operator/Admin | `false` (immutable versioned spec) | `false` | Authenticated EMP-012 Reader |
| `emp012_datasets/{datasetId}` | Operator/Admin | `false` (immutable SHA-256 versioned) | `false` | Authenticated EMP-012 Reader |
| `emp012_engine_runs/{runId}` | Operator/Admin | `false` (immutable calculation hash) | `false` | Authenticated EMP-012 Reader |
| `emp012_gate_decisions/{decisionId}` | MGR-003/MGR-004/CEO-001 (`!= ownerUid`) | `false` (immutable signed decision) | `false` | Authenticated EMP-012 Reader |
| `emp012_reports/{reportId}` | Operator/Admin | `false` (immutable SHA-256 report) | `false` | Authenticated EMP-012 Reader |
| `emp012_alerts/{alertId}` | Operator/Admin | Operator/Admin (`status`, `updatedAt` only) | `false` | Authenticated EMP-012 Reader |
| `emp012_audit_logs/{auditId}` | Verified user (`actorUid == auth.uid`) | `false` (append-only) | `false` | Owner / Auditor / Admin |
