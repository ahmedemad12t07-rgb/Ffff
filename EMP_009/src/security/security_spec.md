# EMP-009 TITAN GOLD MACROECONOMIC INTELLIGENCE – Security Specification (Phase 0)

## 1. Security Boundary & Zero-Trust Model
- **System**: `EMP-009 – TITAN GOLD MACROECONOMIC INTELLIGENCE` (`SUPREME GOLD AI INSTITUTION`)
- **Instrument Scope**: `XAUUSD – GOLD` ONLY
- **Engine Scope**: Exactly 20 original engines (`ENGINE-001` .. `ENGINE-020`)
- **Authority Prohibition**: EMP-009 has ZERO authority to execute trades, issue buy/sell recommendations, calculate position sizing, set stop-loss or take-profit levels, manage leverage/margin, or override `MGR-003`.

## 2. Core Data Invariants (All 18 Collections + Roles)
1. **Default-Deny Baseline**: Every unauthenticated or unverified (`email_verified != true`) request is denied across all 19 EMP-009 collections (`emp009_roles` + 18 data collections).
2. **Strict Path ID & Size Bounds**: Every single-document ID (`{docId}`) must satisfy `isValidId(id)` (`^[a-zA-Z0-9_-]{1,128}$` or version regex `^[a-zA-Z0-9_.-]{3,64}$`). Every string field has strict `.size()` bounds.
3. **Immutable Historical Records**: `emp009_macro_observations`, `emp009_data_vintages`, `emp009_consensus_snapshots`, `emp009_surprise_results`, `emp009_test_executions`, `emp009_audit_evidence`, `emp009_reports`, and `emp009_source_retrieval_logs` enforce `allow update, delete: if false;` on Firestore and SQLite immutability triggers locally. Revisions create NEW append-only versioned records rather than mutating original first-prints.
4. **Temporal Lock**: Every `createdAt` equals `request.time`; every `updatedAt` on permitted state transitions equals `request.time`.
5. **Pre-Release Consensus Provenance**: `emp009_consensus_snapshots` rejects any record whose `capturedAtIso` is not strictly prior to `releaseAtIso`, preventing post-event consensus leakage.
6. **Separation of Duties (Self-Approval Block)**: Neither `EMP-009` analysts nor any document `ownerUid` may self-approve `emp009_regime_records`, `emp009_research_experiments`, `emp009_system_versions`, or `emp009_test_registry` certification states. Only an independent `AUDITOR` / `MGR-004` (`incoming().ownerUid != request.auth.uid`) or `INSTITUTION_ADMIN` may transition review/approval fields via strict `affectedKeys().hasOnly(...)`.
7. **Strict Query Enforcer (`allow list`)**: Every `allow list` rule evaluates `existing().ownerUid == request.auth.uid || isEmp009Reader()`, preventing unauthenticated scraping or client-side-only filtering.
8. **Credential & Prompt-Injection Isolation**: API keys (`FRED_API_KEY`, `BEA_API_KEY`, `BLS_API_KEY`, etc.) are NEVER stored in Firestore documents or exposed in frontend code. External fetched narratives are sanitized against control characters and instruction injection before persistence or optional server-side LLM usage.

## 3. The "Dirty Dozen" Adversarial Payloads
1. **DD-01 (Identity Spoofing on Create)**: `{ "observationId": "OBS-1", "ownerUid": "victim_uid_999", ... }` submitted by `attacker_uid` -> MUST return `PERMISSION_DENIED` (`incoming().ownerUid == request.auth.uid`).
2. **DD-02 (Unverified Email Spoof)**: Request with matching admin email claim where `request.auth.token.email_verified == false` -> MUST return `PERMISSION_DENIED` (`isVerifiedUser()`).
3. **DD-03 (Shadow/Ghost Field Injection)**: Valid observation payload plus `"isApprovedOverride": true` -> MUST return `PERMISSION_DENIED` (`data.keys().hasOnly(...)`).
4. **DD-04 (Resource Poisoning ID > 128 chars)**: `/emp009_indicators/<1500_char_string>` -> MUST return `PERMISSION_DENIED` (`isValidId(id)`).
5. **DD-05 (Immutable Observation Tampering)**: `UPDATE` or `DELETE` on `/emp009_macro_observations/OBS-001` -> MUST return `PERMISSION_DENIED` (`allow update, delete: if false`).
6. **DD-06 (Immutable Vintage Tampering)**: `UPDATE` or `DELETE` on `/emp009_data_vintages/VIN-001` -> MUST return `PERMISSION_DENIED`.
7. **DD-07 (Self-Approval Escalation on System Version / Experiment)**: Analyst attempts to update `approvalStatus` from `'PENDING_AUDIT'` to `'APPROVED'` where `ownerUid == request.auth.uid` -> MUST return `PERMISSION_DENIED` (`incoming().ownerUid != request.auth.uid`).
8. **DD-08 (Self-Assigned RBAC Role Escalation)**: Non-admin writes `/emp009_roles/{uid}` with `{ "role": "INSTITUTION_ADMIN" }` -> MUST return `PERMISSION_DENIED` (`isEmp009Admin()`).
9. **DD-09 (Client Timestamp Forgery)**: Create payload with client-backdated `createdAt` instead of `request.time` -> MUST return `PERMISSION_DENIED` (`incoming().createdAt == request.time`).
10. **DD-10 (Value Type / Bound Poisoning on Update)**: Update `emp009_economic_events` with `reschedulingCount: -5` or oversized 2KB string -> MUST return `PERMISSION_DENIED` (`isValidEmp009EconomicEvent(incoming())`).
11. **DD-11 (Immutable Audit Evidence Deletion)**: `DELETE` on `/emp009_audit_evidence/AUD-001` -> MUST return `PERMISSION_DENIED`.
12. **DD-12 (Prohibited Trade Order / Authority Bypass)**: HTTP/API attempt to invoke `/api/emp009/execute-order`, `/api/emp009/recommend-trade`, `/api/emp009/set-sl-tp`, `/api/emp009/lot-sizing`, or `/api/emp009/risk/override` -> MUST return `HTTP 403` and record an audit security violation.
