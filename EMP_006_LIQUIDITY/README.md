# EMP-006 – TITAN LIQUIDITY SUPREME (XAUUSD Liquidity & Market Behavior Intelligence)

- **Institution**: SUPREME GOLD AI INSTITUTION
- **Employee ID**: `EMP-006`
- **Role**: Liquidity & Market Behavior Intelligence Analyst (`MGR-002` direct report)
- **Exclusive Instrument**: `XAUUSD` (`H4` External, `H1` Intermediate, `M15` Operational)
- **Authority Boundary**: Strictly analytical/research platform. Live trading / brokerage order execution is **strictly prohibited** (`403 EMP006_NO_LIVE_TRADING_AUTHORITY`).

## Architecture
- `backend_ts/`: Integrated Node.js/TypeScript computational engines, SQLite immutable storage, RBAC, 15-section PDF/CSV report builder, and Express REST endpoints under `/api/emp006/*`.
- `backend/`: Standalone Python 3.11+ FastAPI quantitative liquidity service ready for Cloud Run deployment (`Dockerfile`, `cloudrun/service.yaml`).
- `frontend/`: 26-screen accessible institutional research workbench integrated into the application navigation.
- `tests/`: 58 executable deterministic tests (`T01..T58`) plus Firestore Dirty Dozen security test vectors.
