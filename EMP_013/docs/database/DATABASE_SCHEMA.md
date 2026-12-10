# EMP-013 Database Schema (`data/supreme_gold.db` + Firestore)

## 1. Durable SQLite Tables (21 Entities)
1. `emp013_runtime_state` — active operating mode (`SIMULATION` default) & blocked duplicate counters.
2. `emp013_contract_specs` — verified `XAUUSD` Cent/Standard contract specs with SHA-256 `spec_hash`.
3. `emp013_execution_tasks` — `UNIQUE(idempotency_key)` task intake log.
4. `emp013_orders` — `UNIQUE(task_id)`, `UNIQUE(idempotency_key)`, `UNIQUE(broker_order_id)`, indexed by `(state, updated_at DESC)`.
5. `emp013_order_events` — state transition timeline per order.
6. `emp013_broker_acknowledgments` — broker ACK/NACK receipts & latency telemetry.
7. `emp013_execution_fills` — `PRIMARY KEY (execution_id)` Fill Ledger deduplicating repeated fills.
8. `emp013_position_snapshots` — point-in-time open position states & actual SL/TP.
9. `emp013_account_snapshots` — account balance, equity, floating PnL, margin, and currency consistency.
10. `emp013_market_snapshots` — Bid/Ask quotes, spread points, staleness flag.
11. `emp013_execution_costs` — spread, adverse slippage, commission, swap, and total cost per order.
12. `emp013_reconciliation_records` — 5-way reconciliation outcomes & discrepancies.
13. `emp013_incidents` — severity, escalation (`MGR-003`), and resolution state.
14. `emp013_evidence_records` — hash-chained append-only evidence table guarded by `trg_emp013_evidence_no_update` and `trg_emp013_evidence_no_delete`.
15. `emp013_halt_events` — emergency HALT lifecycle with `requested_by`, `applied_by`, `reviewed_by`, `resumed_by`.
16. `emp013_system_health` — broker adapter connectivity & heartbeat records.
17. `emp013_audit_logs` — hash-chained security/RBAC audit trail guarded by `trg_emp013_audit_no_update` and `trg_emp013_audit_no_delete`.
18. `emp013_test_runs` — official 35-test run summaries.
19. `emp013_test_results` — per-test (`TEST-001`..`TEST-035`) results & evidence refs.
20. `emp013_reports` — generated instances of the 12 official execution integrity reports.
21. `emp013_bridge_nonces` & `emp013_integrations` — HMAC anti-replay nonce registry & 8 institutional peer integration contracts.

## 2. Firebase Firestore Synchronization (`firebase-blueprint.json` & `firestore.rules`)
- Provisioned Database ID: `ai-studio-supremegoldaiins-d4b48c65-8325-45cc-999d-f963a435bf9e` (Project: `gen-lang-client-0145742209`).
- Collections: `/emp013_roles`, `/emp013_contract_specs`, `/emp013_orders`, `/emp013_halt_events`, `/emp013_reconciliations`, `/emp013_incidents`, `/emp013_evidence_records`, `/emp013_reports`, `/emp013_test_runs`, `/emp013_audit_logs`.
- Firestore security rules verified with `npx eslint firestore.rules` (0 errors) and deployed via `fax.DeployRules`.
