# T01..T35 Acceptance Verification Plan

All 35 acceptance tests (`T01` through `T35`) execute deterministically inside isolated SQLite `SAVEPOINT` transactions (`server/emp003/testSuiteModule.ts`) so repeated runs leave no test residue while persisting official pass/fail records into `emp003_test_executions` and updating `emp003_capability_ledger` (`TESTED` — never auto-`APPROVED`).

- **T01–T06**: OHLC validation, duplicate detection, gap detection, `PROVISIONAL` exclusion, True Range, and Wilder `ATR(14)` + unavailable blocking.
- **T07–T16**: Causal swing pivots (`kLeft=3, kRight=3`), look-ahead prevention before `i+3 close`, plateau tie determinism, Support/Resistance, RBD/DBR/RBR/DBD discovery.
- **T17–T20**: Zone boundary geometry (`U > L`, signed/normalized distance), normalized width, interval IoU, and provenance-safe clustering blocking Supply/Demand merges.
- **T21–T24**: Independent reaction separation (`1.0 ATR` + `2 bars`), penetration %, MFE/MAE, and Age/Freshness separation.
- **T25–T29**: 2-close Breakout confirmation, Failed Breakout, Breakout-linked Retest, non-deleting Invalidation, and Acceptance/Rejection refusing wick-only strong claims.
- **T30–T35**: MTF conflict preservation, causal `KnownAtTime <= AnalysisTime`, `AMBIGUOUS_INTRABAR` + self-labeling block, `60/20/20` purged walk-forward + `<30` `INSUFFICIENT DATA`, reproducibility fingerprints, RBAC, immutable audit triggers, CSV formula neutralization, and zero trade execution guard.
