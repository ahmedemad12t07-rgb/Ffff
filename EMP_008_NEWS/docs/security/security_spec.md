# EMP-008 – TITAN NEWS INTELLIGENCE SUPREME
## Phase 0 Security Specification (Eight Pillars & Dirty Dozen Payload Spec)

### 1. Security Roles (Least Privilege)
- `SYSTEM_ADMIN` / `INSTITUTION_ADMIN`: Manages RBAC role assignments (`/emp008_roles`) and system configuration; cannot silently alter immutable first-print archives or audit logs.
- `EMPLOYEE_OPERATOR`: Can ingest validated economic events, source probes, news records, event studies, alerts, and reports owned by `request.auth.uid`; cannot self-approve model versions or mutate immutable audit/first-print trails.
- `RESEARCHER`: Read access + can author event studies (`approvalStatus = UNREVIEWED` / `PENDING_AUDIT`); cannot mutate live alert configurations or role tables.
- `MANAGER_READER`: Read access to institutional intelligence, reports, and risk alerts (`MGR-001`..`MGR-004`).
- `AUDITOR_READ_ONLY`: Read access across all repositories + can review `PENDING_AUDIT` model/study versions where `ownerUid != request.auth.uid` (strict separation of duties).
- `SERVICE_ACCOUNT`: Backend scheduled/integration ingestion identity verified via server-side auth.

### 2. Core Data Invariants
1. **No Anonymous / Unverified Writes**: Every Firestore read/write requires `request.auth != null && request.auth.token.email_verified == true`.
2. **Bitemporal & Server Timestamp Integrity**: `createdAt == request.time` on creation; `updatedAt == request.time` on update; `createdAt` and `firstPrintVersion` are immutable.
3. **Immutable First-Print & Audit Logs**: `emp008_audit_logs` and `emp008_events` original first-print snapshots block updates/deletes (`allow update, delete: if false` on audit logs, and immutable `actualFirstPrint` / `originalPrevious` fields on updates).
4. **Separation of Duties**: Creator (`ownerUid`) cannot self-approve (`approvalStatus == 'APPROVED'`) an `emp008_event_studies` record unless holding an independent role; auditor review explicitly enforces `incoming().ownerUid != request.auth.uid`.
5. **No Trade Authority**: No EMP-008 collection stores live broker execution credentials, order tickets, position sizes, or risk overrides.
6. **External Content Untrusted**: All ingested headlines/URLs/payloads are strictly length-bounded, sanitized for `javascript:`/`data:` schemes, and stripped of prompt/CSV formula prefixes.

### 3. The "Dirty Dozen" Adversarial Payloads (Must All Fail)
1. **Identity Spoofing**: Creating `/emp008_events/{id}` with `ownerUid: "victim_uid"` while authenticated as `"attacker_uid"`.
2. **Self-Role Escalation**: Authenticated `RESEARCHER` writing `/emp008_roles/{uid}` with `role: "SYSTEM_ADMIN"`.
3. **Email Verification Spoof**: Token claiming admin email string while `token.email_verified == false`.
4. **Shadow Field Injection**: Creating `/emp008_news/{id}` with an extra ghost key `"autoVerifiedOverride": true` outside `hasOnly(...)`.
5. **ID Resource Poisoning**: Writing `/emp008_events/<2KB string>` or invalid symbols `../evil` bypassing `^[a-zA-Z0-9_-]{3,128}$`.
6. **Temporal Spoofing**: Supplying client-forged past `createdAt` timestamp instead of `request.time`.
7. **Audit Log Tampering**: Issuing `update` or `delete` on `/emp008_audit_logs/{auditId}`.
8. **First-Print Overwrite**: Mutating `eventId`, `canonicalEventId`, or `createdAt` on `/emp008_events/{eventId}`.
9. **Self-Approval Bypass**: Study creator attempting to update `approvalStatus` from `'PENDING_AUDIT'` to `'APPROVED'`.
10. **Terminal State Resurrection**: Mutating an alert in terminal `'DELIVERED'` or `'CANCELLED'` state back to `'QUEUED'`.
11. **Unconstrained List Scraping**: Attempting unscoped collection `list` without verified institutional role or ownership.
12. **Script / Formula / Value Poisoning**: Injecting oversized (>5000 char) or invalid-type field values into `importance` / `verificationStatus` enums.
