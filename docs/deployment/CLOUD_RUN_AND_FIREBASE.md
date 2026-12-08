# Deployment & Infrastructure Topology (Cloud Run, Firebase & Local SQLite)

## Active Runtime (Current Environment)
- **Web & API**: React + TypeScript + Vite SPA served by Express on Node.js (`port 3000`).
- **Active Persistence**: Local `better-sqlite3` database (`gold_institution.db`) with `WAL` mode, foreign keys, and SQLite `BEFORE DELETE` / `BEFORE UPDATE` immutability triggers.
- **Authentication**: Local scrypt password hashing + HMAC-SHA256 bearer session tokens (`server/auth.ts`).

## Optional Production Reference Components (Pending Provisioning)
- **Firestore Security Rules & Indexes**: Defined in `firestore.rules` and `firestore.indexes.json`; live Firebase project provisioning is `PENDING`.
- **Standalone Python Statistical Worker**: Provided in `research-worker/` (`FastAPI` + `numpy`/`scipy`/`pandas`/`pytest`); run separately via `uvicorn app.main:app --port 8081` and set `EMP003_PYTHON_WORKER_URL` when deploying off-node compute.
- **External Market Connectors**: Twelve Data historical XAU/USD feed uses `INSTITUTIONAL_API_KEY` and Deriv WebSocket uses `DERIV_API_TOKEN` via server environment variables.
