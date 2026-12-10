# EMP-012 – SUPREME QUANTITATIVE RISK & PROBABILITY ANALYST (v3.0)

**Institution:** SUPREME GOLD AI INSTITUTION  
**Employee ID:** `EMP-012`  
**Direct Manager:** `MGR-003` (Director of Risk & Capital Protection)  
**Executive Authority:** `CEO-001` (SUPREME AI CEO)  
**Primary Instrument:** `XAUUSD` (Gold Only)  
**Timeframes:** `M15` (Primary), `H1` / `H4` (Supporting)  
**Account Type:** Cent Account (`USC` — explicitly verified; never inferred from account labels)  
**Operating Stage:** Historical Backtesting & Demo Validation  

---

## Mission & Institutional Boundaries

EMP-012 is the independent quantitative risk, probability, simulation, statistical validation, and non-execution governance intelligence unit within SUPREME GOLD AI INSTITUTION.

### Explicit Institutional Prohibitions (Fail-Closed)
1. **Never executes trades** or connects to live broker order-routing. (`POST /api/v1/emp012/execute-order` always returns HTTP `403`).
2. **Never issues BUY / SELL / HOLD trading signals.**
3. **Never determines executable lot sizes** (`POST /api/v1/emp012/lot-sizing/override` always returns HTTP `403` — exclusive domain of `EMP-011`).
4. **Never develops strategies** (exclusive domain of `EMP-005`).
5. **Never modifies institutional risk limits** or overrides `MGR-003`.
6. **Never self-approves gates, reports, or audits** (`MGR-003`, `MGR-004`, or `CEO-001` only).
7. **Never infers Cent conversion factors from account labels** (`BLOCKED_UNVERIFIED` until verified).
8. **Never mixes `BACKTEST` and `DEMO` datasets** in a single run or silently substitutes missing values.
9. **Never uses LLMs as calculation engines** — Gemini (`gemini-4-hydrogen`) is strictly read-only over already persisted deterministic outputs (`POST /api/v1/emp012/explain`).

---

## Quick Verification Commands

```bash
# Run EMP-012 unit, governance, RBAC, audit chain, and HTTP API tests
npx vitest run EMP_012/tests/

# Verify TypeScript strict types and client Vite production bundle
npx tsc --noEmit
npm run build

# Verify Firestore rules syntax
npx eslint firestore.rules
```

---

## Directory Layout

- `/EMP_012/config/` — Identity, 30 official engine registry, 16 gates, 26 UI pages, RBAC roles.
- `/EMP_012/types/` — Canonical TypeScript interfaces.
- `/EMP_012/utils/` — `Decimal.js` high-precision statistics, Mulberry32 PRNG, Student-t, Cornish-Fisher, rank correlations, SHA-256 hashing.
- `/EMP_012/schemas/` — Strict Zod input validation schemas.
- `/EMP_012/engines/` — All 30 logical engines (`ENGINE_001` through `ENGINE_030`) + unified `registry.ts`.
- `/EMP_012/services/` — Ingestion/cleaning, RBAC governance guards, async job runner, inter-unit contracts, Express API routes.
- `/EMP_012/database/` — SQLite durable repository with append-only audit chain triggers and Firestore security spec.
- `/EMP_012/client/` — Complete 26-page React + TypeScript quantitative analytics UI.
- `/EMP_012/tests/` — Automated mathematical fixture, ingestion integrity, governance, and API test suites.
