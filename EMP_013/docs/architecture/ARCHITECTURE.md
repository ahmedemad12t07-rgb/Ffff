# EMP-013 Architecture — TITAN EXECUTION INTEGRITY MONITOR (v2.0.0)

## 1. Identity & Institutional Authority
- **Institution**: SUPREME GOLD AI INSTITUTION
- **Employee ID**: EMP-013 (`TITAN EXECUTION INTEGRITY MONITOR`)
- **Direct Manager**: MGR-003 (Director of Risk & Capital Protection)
- **Independent Auditors**: MGR-004 / EMP-014
- **Executive Authority**: CEO-001
- **Primary Instrument**: `XAUUSD` (Gold Only)

## 2. Core Boundaries
- Strictly monitors, verifies, and reconciles execution lifecycle, fills, SL/TP protection, account consistency, and emergency HALTs.
- **Not a trading strategy engine, signal generator, or position-sizing authority** (never overrides EMP-011 or EMP-012).
- **REAL TRADING STRICTLY PROHIBITED (`HTTP 403`)**: Only `SIMULATION` (default), `PAPER`, and `DEMO` (disabled until an external MT5 Demo Bridge passes live health & non-real verification) are modeled.

## 3. Layered System Architecture
1. **Deterministic Engine Layer (`EMP_013/modules/`)**: 18 pure `Decimal.js` calculation & state engines (`ENG-001` through `ENG-018`) coordinated via `runAll18Emp013Engines`.
2. **Broker Adapter Layer (`EMP_013/adapters/`)**: Isolated `IBrokerAdapter` (10 methods) implemented by `MockBrokerAdapter`, `PaperBrokerAdapter`, and guarded `Mt5DemoAdapter`.
3. **Orchestration & Security Layer (`EMP_013/services/`, `EMP_013/security/`)**: Atomic SQLite transaction reservation, 12-state transition guard, separated-duty HALT controller, 7-role RBAC matrix, and HMAC-SHA256 + anti-replay webhook verifier.
4. **Durable Storage & Cloud Sync**: 21 SQLite tables (`data/supreme_gold.db`) with immutable `BEFORE UPDATE` / `BEFORE DELETE` triggers on Evidence & Audit tables, paired with Firestore security rules (`firestore.rules` sections 26–27) and `firebase-blueprint.json`.
5. **Presentation Layer (`EMP_013/client/`)**: 18 bilingual Arabic/English (`RTL`/`LTR`) institutional monitoring pages mounted inside `/src/pages/Emp013Page.tsx`.
