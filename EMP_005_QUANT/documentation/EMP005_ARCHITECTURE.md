# EMP-005 — TITAN QUANT SUPREME Architecture & Specifications

## 1. Institutional Mandate & Jurisdiction
- **Employee ID:** `EMP-005` (`TITAN QUANT SUPREME`)
- **Direct Manager:** `MGR-002` — Director of Strategy & Opportunities
- **Executive Authority:** `CEO-001` — Supreme AI CEO
- **Scope:** Quantitative Strategy Research, Event-Driven Simulation, Statistical Validation, Walk-Forward, Overfitting Detection (DSR/PBO), Monte Carlo, Transaction Cost Analysis, Portfolio Overlap Research, and Failure Intelligence on `XAUUSD` (`M15`, `H1`, `H4`).
- **Hard Boundaries:** Zero real trade execution authority; zero capital/risk sizing approval (`MGR-003` exclusive); zero self-approval (`MGR-004` / `EMP-014` independent).

## 2. 25 Official Engines
All 25 engines (`ENG-01`..`ENG-25`) are registered in `emp005_engine_status` with explicit input/output schemas, dependency graphs, and error policies. Remote Python service connectivity (`ENG-25`) degrades transparently when `EMP005_PYTHON_WORKER_URL` is unconfigured.

## 3. Data Integrity & Reproducibility Guarantees
- Causal feature invariant: `KnownAtTime <= DecisionTime`
- Higher-timeframe alignment: `htf.CloseTime <= m15.CloseTime`
- Intrabar SL/TP conflicts: Conservative `SL_FIRST` (never optimistic)
- Reproducibility tuple: `(DATA_HASH, CONFIG_HASH, CODE_VERSION, RANDOM_SEED, OUTPUT_HASH)`
- Audit Chain: Append-only SHA-256 hash chain protected by SQLite/PostgreSQL immutability triggers
