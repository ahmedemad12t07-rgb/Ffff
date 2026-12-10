# EMP-006 Testing & Operations Manual

- **Integrated Node.js/TypeScript 58-Test Suite (`T01..T58`)**: Triggered via UI or `POST /api/emp006/tests/run`.
- **Python Unit Tests**: `PYTHONPATH=EMP_006_LIQUIDITY/backend python3 -m unittest discover -s EMP_006_LIQUIDITY/backend/tests`.
- **Firestore Rules Static Lint**: `npx eslint firestore.rules`.
- **Operational Incident Guard**: All failures are recorded in `emp006_failure_log`; live execution attempts automatically append audit logs + critical incidents and return `403 EMP006_NO_LIVE_TRADING_AUTHORITY`.
