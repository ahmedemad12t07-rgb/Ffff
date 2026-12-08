# EMP-004 TITAN SUPREME — Security Specification (Phase 0 Security TDD)

## 1. Core Data Invariants
1. **Default-Deny Enforcement**: Every unspecified Firestore path fails closed (`allow read, write: if false`).
2. **No Self-Elevation**: Users cannot write or elevate their own role in `/emp004_roles/{userId}` or `/admins/{userId}`.
3. **Verified Identity Required**: Every authenticated write requires `request.auth.token.email_verified == true`.
4. **Strict Separation of Duties (EMP-004 vs MGR-004)**:
   - `EMP-004` cannot approve its own change requests (`approvalStatus == 'APPROVED'` blocked unless `isAuditor()` / `isAdmin()`).
   - `EMP-004` cannot promote an indicator's `validationStatus` to `VALIDATED` without `MGR-004` (`AUDITOR`) or `SYS_ADMIN`.
5. **Immutable Evidence**: Datasets, experiments, audit logs, and reports cannot be updated or deleted once written (`allow delete: if false`).
6. **PII Isolation**: User email lives solely in `/users/{userId}/private/{docId}` readable only by `request.auth.uid == userId` or `isAdmin()`.
7. **Temporal Integrity**: All `createdAt` and `updatedAt` timestamps on Firestore client writes must match `request.time`.

## 2. Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated Read**: `GET /emp004_datasets/DS-001` with `auth = null`.
2. **Unverified Email Write**: `CREATE /emp004_datasets/DS-002` with `email_verified = false`.
3. **Role Self-Elevation**: `CREATE /emp004_roles/{uid}` with `role = 'SYS_ADMIN'` by non-admin.
4. **Shadow Field Injection**: `CREATE /emp004_indicators/IND-1` containing unexpected extra field `isAutoApproved: true`.
5. **ID Poisoning (>128 chars)**: `CREATE /emp004_datasets/<1500_char_id>` violating `isValidId()`.
6. **Self-Approval of Change Request**: `UPDATE /emp004_change_requests/CHG-1` setting `approvalStatus = 'APPROVED'` as `EMP-004` owner.
7. **Audit Log Tampering**: `UPDATE` or `DELETE` on `/emp004_audit_logs/AUD-1` by any user (including admin).
8. **Experiment History Deletion**: `DELETE /emp004_experiments/EXP-1` attempting to erase negative results.
9. **Spoofed Owner ID**: `CREATE /emp004_experiments/EXP-2` with `ownerUid = 'someone-else'`.
10. **PII Blanket Read**: `GET /users/otherUid/private/info` by an authenticated non-owner non-admin user.
11. **Backdated Timestamp Injection**: `CREATE /emp004_datasets/DS-003` with `createdAt` != `request.time`.
12. **Blanket List Query Scraping**: `LIST /emp004_datasets` without `ownerUid == request.auth.uid` filter when user is not `isInstitutionalReader()`.
