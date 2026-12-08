# EMP-004 TITAN SUPREME — System Architecture

## 1. Jurisdictional Boundaries
- **Owned by EMP-004:** Moving averages, momentum indicators, volatility metrics, ADX/DMI trend strength, statistical moments, MTF indicator causality (`M15`/`H1`/`H4`), dependency/ablation analysis, quantitative regimes, purged/embargoed walk-forward research, and OOS probability calibration.
- **Strictly Prohibited:** Market structure swings/BOS/CHOCH (EMP-001), candlestick pattern labels (EMP-002), S/R & supply-demand zones (EMP-003), risk sizing (MGR-003), strategy generation (MGR-002), trade execution (`403 ERR_ZERO_EXECUTION_VIOLATION`), and self-approval of changes or `VALIDATED` indicator states (`MGR-004`/`AUDITOR` exclusive).

## 2. 15 Internal Engines (`E01`–`E15`)
1. `E01` Data Validation (`/emp004/src/datasets/dataValidationEngine.ts`) — CSV parsing, fail-closed OHLC/monotonic/duplicate/gap/incomplete-bar validation, SHA-256 dataset fingerprints.
2. `E02` Indicator Registry (`/emp004/src/indicators/indicatorRegistry.ts`) — Versioned registry & non-self-promoting status guard.
3. `E03` Trend Strength (`/emp004/src/trend-strength/trendStrengthEngine.ts`) — ADX/DMI (`firstValidAdxIndex = 2*n - 1`) & normalized MA slope.
4. `E04` Momentum (`/emp004/src/momentum/momentumEngine.ts`) — Value / State / Signal / Probability separation.
5. `E05` Volatility (`/emp004/src/volatility/volatilityEngine.ts`) — TR, ATR/ATR%, HV, RV, Bollinger (`ddof=0`), Keltner, Donchian (prior bars), point-in-time percentiles, shock & clustering.
6. `E06` Statistical Features (`/emp004/src/statistical/statisticalFeatureEngine.ts`) — Mean, Std (`ddof=0|1`), Z-Score (`UNDEFINED` on std=0), MAD, quantiles, skew, excess kurtosis, autocorr.
7. `E07` Multi-Timeframe (`/emp004/src/multi-timeframe/mtfEngine.ts`) — Causal `closeTime <= analysisTimeUtc` join preserving cross-TF conflicts.
8. `E08` Dependency & Redundancy (`/emp004/src/dependency/dependencyEngine.ts`) — Pearson, Spearman, Mutual Information (bits), OOS feature ablation.
9. `E09` Quantitative Regimes (`/emp004/src/regime/regimeEngine.ts`) — Volatility, momentum, directional strength, noise level, transition, plus `NEWS CONTEXT UNAVAILABLE`.
10. `E10` Signal Reliability (`/emp004/src/reliability/reliabilityEngine.ts`) — Forward-return hit rates, MFE/MAE, negative findings.
11. `E11` Research Lab (`/emp004/src/research/researchLabEngine.ts`) — Chronological 60/20/20, nested walk-forward, purge & embargo, Benjamini-Hochberg FDR, idempotency, SHA-256 hash.
12. `E12` Calibration (`/emp004/src/calibration/calibrationEngine.ts`) — Platt Scaling & Isotonic (PAVA), Brier, LogLoss, ECE/MCE, Wilson 95% CI, `INSUFFICIENT DATA` gate (`N < 30`).
13. `E13` Monitoring (`/emp004/src/monitoring/monitoringEngine.ts`) — Baseline vs recent drift checks & operational states (`NORMAL`/`DEGRADED`/`DATA INVALID`/`BLOCKED`/`NO CONCLUSION`).
14. `E14` Reporting (`/emp004/src/reporting/reportingEngine.ts`) — 10 institutional report types + sanitized CSV export.
15. `E15` Audit & Governance (`/emp004/src/audit/auditAndGovernanceEngine.ts`) — SHA-256 hash chain, change control, institutional contracts, 20 gates, ground-truth RBAC, execution block.

## 3. Persistence Split & Honest Storage Posture
- **SQLite (`/server/db.ts`):** Canonical local persistence for datasets, closed/incomplete OHLC bars, research runs, calibration metrics, monitoring, immutable audit chain, and RBAC tables.
- **Firebase Auth & Cloud Firestore (`/src/firebase.ts`, `firestore.rules`, `firebase-blueprint.json`):** Optional Google Sign-In + Firestore institutional metadata sync enforced via Eight Pillars rules.
- **Cloud Storage:** Not configured on this tier; raw CSV uploads are explicitly tagged `TEMP_UPLOAD_CLOUD_STORAGE_NOT_CONFIGURED` while structured candles persist in SQLite.
