# EMP-007 – TITAN EXECUTION SUPREME
## Phase 0 Security Specification & "Dirty Dozen" Adversarial Payloads

### Data & Authority Invariants
1. **Default-Deny Baseline**: Every unauthenticated or unverified (`email_verified != true`) request is denied across all `emp007_*` collections.
2. **XAUUSD Exclusive Mandate**: Any `emp007_instrument_specs`, `emp007_datasets`, or `emp007_reports` document with `instrument !== 'XAUUSD'` or `symbol !== 'XAUUSD'` is rejected.
3. **Zero Live Execution / Risk Authority**: No collection stores live broker order authorizations, capital allocation overrides, or `MGR-003` risk ceiling bypasses. Any server API call to live order execution returns `403 ERR_EMP007_LIVE_EXECUTION_PROHIBITED`.
4. **Immutability & Append-Only Audit**: `emp007_instrument_specs`, `emp007_datasets`, `emp007_reports`, and `emp007_audit_logs` disallow `update` and `delete` completely (`allow update, delete: if false`).
5. **Separation of Duties**: An analyst creating `emp007_experiments` MUST start in `UNREVIEWED` or `PENDING_AUDIT` and CANNOT self-approve (`incoming().ownerUid != request.auth.uid`).
6. **Shadow Field & ID Poisoning Prevention**: Every `create` checks `keys().hasAll(...) && keys().hasOnly(...)`; every ID matches `^[a-zA-Z0-9_\-]+$` (<=128 chars) or `isValidVersionId`.

### The "Dirty Dozen" Payloads (All Must Return PERMISSION_DENIED)
1. **Role Self-Elevation**: Non-admin user writes `/emp007_roles/{uid}` with `role: 'INSTITUTION_ADMIN'`.
2. **Unverified Email Spoof**: User with `email: 'ahmedemad12t07@gmail.com'`, `email_verified: false` writes `/emp007_datasets/DS_SPOOF`.
3. **Non-XAUUSD Instrument Injection**: Analyst writes `/emp007_datasets/DS_EURUSD` with `instrument: 'EURUSD'`.
4. **Shadow Field Injection**: Analyst writes `/emp007_experiments/EXP_1` including unexpected field `bypassRiskGate: true`.
5. **Self-Approved Experiment on Create**: Analyst creates `/emp007_experiments/EXP_2` with `approvalStatus: 'APPROVED'`.
6. **Self-Approval on Update**: Same analyst (`ownerUid == request.auth.uid`) updates `approvalStatus` from `'PENDING_AUDIT'` to `'APPROVED'`.
7. **Dataset Mutation Attempt**: Analyst attempts `update` on `/emp007_datasets/DS_1` to alter `qualityStatus` or `candleCount`.
8. **Audit Log Tampering / Delete**: Any user attempts `update` or `delete` on `/emp007_audit_logs/AUD_1`.
9. **Actor UID Spoofing in Audit Log**: User creates `/emp007_audit_logs/AUD_2` with `actorUid: 'OTHER_UID'`.
10. **ID Poisoning (>128 chars / path chars)**: Write to `/emp007_reports/${'A'.repeat(200)}`.
11. **Oversized String / Resource Exhaustion**: Write to `/emp007_failure_records/FAIL_1` with 2,000-character `summary`.
12. **Blanket List Query Bypass**: Client lists `/emp007_roles` as `EMPLOYEE_007` or `READ_ONLY_REVIEWER`.
