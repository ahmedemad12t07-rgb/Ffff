# EMP-011 System Architecture (`ARCHITECTURE.md`)

1. **Identity & Authority Separation**:
   - `MGR-003`: Sole authority to create and approve Risk Policies and approve Level 2–4 recoveries.
   - `CEO-001`: Executive authority required for Level 5 Critical Escalation recovery and governance exception oversight.
   - `EMP-011`: Deterministic capital calculation, pre-trade validation, simulations, independent cross-check, read-only monitoring, and audit reporting.
2. **Engine Pipeline (25 Engines across 5 Groups)**:
   - Group A (`ENG-001`..`ENG-003`): Account, Broker Specs, Capital Normalization
   - Group B (`ENG-004`..`ENG-008`): Risk Budget, Position Sizing (`LINEAR_ANALYTICAL` & `DISCRETE_STEP_SOLVER`), Stop Loss, Expectancy, Total Open Risk
   - Group C (`ENG-009`..`ENG-013`): Drawdown, Margin, Emergency Protection (5 Levels), Preservation, Consecutive Losses
   - Group D (`ENG-014`..`ENG-018`): Costs (Zero-Double-Counting), FX Conversion, Exposure, Correlation, Portfolio Risk
   - Group E (`ENG-019`..`ENG-025`): 19-Step Pre-Trade Gate, Data Integrity, Stress Test, Monte Carlo (`Mulberry32` seeded), Risk Decision Intelligence, Governance/RBAC, Capital Audit & 25 Reports
3. **Database Dual Architecture**:
   - **PostgreSQL + Prisma (`schema.prisma` / `001_emp011_initial.sql`)**: 28 normalized relational tables with database-level `BEFORE UPDATE/DELETE` immutability triggers on `emp011_audit_events`. Adapter (`postgresAdapter.ts`) checks `DATABASE_URL` and reports `BLOCKED` honestly if Cloud SQL/PostgreSQL is not provisioned.
   - **SQLite Durable Engine (`sqliteStore.ts`)**: Active institutional persistence with atomic transactions (`BEGIN/COMMIT/ROLLBACK`), SHA-256 tamper-evident hash chain, and SQLite triggers rejecting `UPDATE`/`DELETE` on `emp011_audit_events`.
