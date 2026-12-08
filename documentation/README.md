# EMP-004 TITAN SUPREME — Technical Indicators & Volatility Intelligence

**Institution:** SUPREME GOLD AI INSTITUTION  
**Employee ID:** `EMP-004` (`TITAN SUPREME`)  
**Direct Manager:** `MGR-001` (`Director of Market Intelligence`)  
**Executive Supervisor:** `CEO-001`  
**Independent Audit:** `MGR-004` (`Director of Quality, Audit & Operations`)  
**Instrument & Timeframes:** `XAUUSD` ONLY · Primary `M15` · Supporting `H1`, `H4`  
**Mandate:** Strict quantitative indicator, momentum, volatility, statistical feature, MTF, research & calibration measurement unit. Zero trade execution; zero self-approval of changes or `VALIDATED` status.

## Directory Map
- `/emp004/src/` — 15 modular TypeScript engines (`E01`–`E15`) + canonical math core (`/emp004/src/quant-core/indicators/mathCore.ts`).
- `/emp004/tests/testSuite.ts` — 55 executable unit, parity, research, RBAC, and persistence tests (`TEST-001..TEST-055`).
- `/emp004/tests/security/firestore.rules.test.ts` — 12 static Firestore Eight Pillars security tests.
- `/emp004/python-reference/` — Independent Python 3.11 reference package + parity fixtures (`/fixtures/parity_fixtures.json`).
- `/server/` — SQLite persistence (`/server/db.ts`), HMAC session + RBAC (`/server/auth.ts`), and Express REST API (`/server/routes.ts`).
- `/src/pages/Emp004Page.tsx` & `/src/components/emp004/` — 17-screen React frontend workspace + Firebase Auth/Firestore integration (`/src/firebase.ts`).
- `/documentation/` — Architecture, formula registry, REST API, security spec, verification plan, and runbook.

## Quick Verification Commands
```bash
npm run lint
npm run build
npx eslint firestore.rules
npx tsx emp004/tests/security/firestore.rules.test.ts
python3 -m unittest emp004/python-reference/tests/test_emp004_parity.py -v
```
