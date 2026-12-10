# EMP-011 – SUPREME CAPITAL MANAGEMENT SPECIALIST (Version 4.0)

**Institution:** SUPREME GOLD AI INSTITUTION  
**Employee ID:** EMP-011  
**Direct Manager:** MGR-003  
**Executive Authority:** CEO-001  
**Primary Market:** XAUUSD (Gold Only)  
**Target Account:** Cent Account  
**Operating Sequence:** Historical Backtesting → Demo Validation  
**Initial Account Status:** `NOT_ESTABLISHED`  

## Core Engineering Mandate
- **Fail-Closed Deterministic Risk Validation:** Never infers balances, equity, broker specifications, risk policies, or Cent account money scaling (`ACCOUNT_SPECIFICATION_UNVERIFIED` / `RISK_POLICY_NOT_CONFIGURED`).
- **Zero Execution Authority:** EMP-011 is strictly prohibited from opening, modifying, or closing broker positions (`HTTP 403 EMP011_EXECUTION_PROHIBITED`).
- **Precision Math (`Decimal.js`):** 28 formal financial formulas (`F-001`..`F-028`) + strict downward step-size rounding (`floor`) + independent cross-check verification.
- **25 Deterministic Engines (`ENG-001`..`ENG-025`)** across 5 institutional groups + 5 Protection Levels + 19-Step Pre-Trade Gate + 25 Reports (`RPT-001`..`RPT-025`) + 23 Acceptance Gates (`GATE_01`..`GATE_23`).
- **Bilingual UI (Arabic RTL / English LTR):** 26 specialized operational pages (`P01`–`P26`) integrated into the main SUPREME GOLD AI INSTITUTION workbench.

## Directory Structure
- `EMP_011/shared/` – Identity constants, TypeScript domain contracts, Zod runtime validation schemas
- `EMP_011/core/` – 28 Decimal.js formulas, 25 deterministic engines, Historical Backtesting validator, Read-Only Demo guard
- `EMP_011/database/` – 28-model Prisma PostgreSQL schema, explicit SQL DDL migration, clean seeds, `pg.Pool` health adapter, SQLite durable store with SHA-256 hash-chained audit triggers
- `EMP_011/server/` – Express `/api/v1/*` routes, RBAC, sliding-window rate limiter, OpenAPI 3.1 specification, 7 institutional contracts
- `EMP_011/client/` – 26-page Arabic RTL / English LTR institutional React workbench
- `EMP_011/tests/` – 75+ automated unit/integration/regression/security cases + 7 `fast-check` property-based tests + Express HTTP tests
- `EMP_011/documentation/` – Architecture, API Docs, Formulas, Engines, Security, Deployment, Test Report, Audit Report
