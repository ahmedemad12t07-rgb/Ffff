# EMP-004 Verification & Testing Plan

## 1. Automated Executable Test Suite (`TEST-001..TEST-055`)
Location: `/emp004/tests/testSuite.ts`
- **Indicators & Formulas (`TEST-001..017`, `TEST-041..046`):** SMA, EMA seed=SMA, WMA, HMA (`floor(n/2)`, half-up `sqrt(n)`), Wilder smoothing, RSI (including `100` and `UNDEFINED_FLAT`), MACD (12/26/9), Stochastic (`RANGE_ZERO`), ROC, TR gap handling, ATR, DMI/ADX (`2*n - 1` index 27), Bollinger (`ddof=0`), Keltner, Donchian prior-only bars, HV annualization convention (`252*barsPerDay`), RV, Z-Score (`ddof=0|1` & `UNDEFINED` on std=0), point-in-time percentile causality.
- **Data Validation & Resilience (`TEST-018..023`, `TEST-055`):** Gaps, duplicate timestamps, invalid OHLC, incomplete candle isolation, mixed source guard, extreme floating stability, NaN fail-closed block.
- **MTF, Dependency, Regime, Research & Calibration (`TEST-024..035`, `TEST-047`, `TEST-049`, `TEST-052`):** Causal As-Of sync + conflict preservation, OOS ablation, mutual information, regime + `NEWS CONTEXT UNAVAILABLE`, volatility shocks, 60/20/20 purged/embargoed walk-forward, nested WF, BH FDR, idempotency, Platt/Isotonic calibration (`N<30` refusal + train overlap guard).
- **Governance, Parity, Security & Audit (`TEST-036..040`, `TEST-048`, `TEST-050`, `TEST-051`, `TEST-053`, `TEST-054`):** 16-field reports, CSV injection neutralization, honest source statuses, 14+ field contracts, self-approval blocks, `RBAC`, SQLite immutability triggers, unbroken SHA-256 audit chain, and TS/Python parity (`<= 1e-6`).

## 2. Python Cross-Language Reference Parity
- Reference Formulas: `/emp004/python-reference/formulas/indicators.py`
- Parity Fixtures: `/emp004/python-reference/fixtures/parity_fixtures.json`
- Python Runner (stdlib `unittest` + `pytest` compatible): `python3 -m unittest emp004/python-reference/tests/test_emp004_parity.py -v`

## 3. Security & Firestore Verification
- ESLint Security Rules: `npx eslint firestore.rules`
- Firestore Eight Pillars Assertions: `npx tsx emp004/tests/security/firestore.rules.test.ts`
- Runtime HTTP RBAC & Zero-Execution Probe against live Express port `3000`.
