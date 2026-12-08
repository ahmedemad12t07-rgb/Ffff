# EMP-005 — TITAN QUANT SUPREME (`EMP_005_QUANT`)

**Institution:** SUPREME GOLD AI INSTITUTION  
**Employee ID:** `EMP-005`  
**Official Name:** `TITAN QUANT SUPREME`  
**Role:** Quantitative Strategy Engineer  
**Direct Manager:** `MGR-002` — Director of Strategy & Opportunities  
**Executive Supervisor:** `CEO-001` — Supreme AI CEO  
**Instrument Scope:** `XAUUSD` ONLY (`M15` primary; `H1` / `H4` supporting)  

## Governance & Mandate Boundaries
- **ZERO LIVE TRADING AUTHORITY:** EMP-005 cannot submit brokerage orders, modify live capital limits, or initiate real trades. Any execution simulation attempt returns `403 EMP005_NO_LIVE_TRADING_AUTHORITY`.
- **ZERO RISK APPROVAL AUTHORITY:** Portfolio research computes research-only correlations, overlap, and marginal contribution (`NOT APPROVED POSITION SIZING`). Capital & risk sizing belong exclusively to `MGR-003`.
- **INDEPENDENT AUDIT & APPROVAL:** EMP-005 cannot self-approve strategies, validation gates, or audit status. Independent review belongs to `MGR-004`, `EMP-014`, `EMP-015`, `MGR-002`, and `CEO-001`.
- **ZERO FABRICATION:** All test fixtures are tagged `SYNTHETIC_TEST_DATA`, all market feeds distinguish real imported/Twelve Data history from synthetic benchmarks, and unconfigured external services (`EMP005_PYTHON_WORKER_URL`, PostgreSQL Cloud SQL when unprovisioned) report exact `DEGRADED` / `NOT_CONFIGURED` status honestly.

## Directory Structure
- `frontend/` — 23-screen Quantitative Strategy Engineering Workbench (`src/pages/Emp005Page.tsx` wrapper + modular screens)
- `backend/` — Node.js/TypeScript deterministic engines (`ENG-01`..`ENG-25`), event-driven backtester, statistics, walk-forward, optimization, overfitting, Monte Carlo, costs, failure intelligence, reporting & handoffs
- `quant_engine/` — Independently deployable Python FastAPI microservice (`NumPy`, `Pandas`, `SciPy`, `Statsmodels`, `Pytest`)
- `database/` — PostgreSQL DDL migrations (`001_emp005_initial.sql`), TypeScript entity contracts, SQLite active repository, and PostgreSQL repository adapter
- `storage/` — Path-confined local artifact storage (`datasets/`, `experiments/`, `reports/`, `artifacts/`) with SHA-256 manifests
- `configuration/` — Versioned XAUUSD broker specs, engine configurations, and cost profiles
- `documentation/` — Architecture, API Contracts, and Engine Mathematical Specifications
- `deployment/` — Dockerfiles and Cloud Run manifests
- `tests/` — 30 Core Acceptance Tests (`AT-001..AT-030`), 12 Execution & Integrity Tests (`EX-001..EX-012`), and 6 Security/Adversarial Tests (`SEC-001..SEC-006`)
