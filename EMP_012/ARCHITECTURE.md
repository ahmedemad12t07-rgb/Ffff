# EMP-012 Architecture Specification (v3.0)

## 1. Layered System Topology

```
[ React 26-Page Workbench (/EMP_012/client -> /src/pages/Emp012Page.tsx) ]
                                  │  Bearer JWT + Zod JSON
                                  ▼
[ Express Versioned API (/EMP_012/services/api/registerEmp012Routes.ts) ]
   ├── RBAC & Non-Self-Approval Guard (/EMP_012/services/governance/rbac.ts)
   ├── Two-Step Ingestion & Cleaning (/EMP_012/services/ingestion/index.ts)
   ├── Async Simulation Job Runner (/EMP_012/services/jobs/jobRunner.ts)
   ├── Inter-Unit Contract Bus (/EMP_012/services/integrations/contracts.ts)
   └── Gemini Verified-Record Explainer (server-side proxy only)
                                  │
                                  ▼
[ 30 Deterministic Quantitative Engines (/EMP_012/engines/* + registry.ts) ]
                                  │
                    ┌─────────────┴─────────────┐
                    ▼                           ▼
     [ SQLite Durable Repo ]       [ Firestore Sync & Rules ]
     (data/supreme_gold.db)        (/firebase-blueprint.json & /firestore.rules)
```

---

## 2. The 30 Official Quantitative Engines (`ENGINE_001` – `ENGINE_030`)

| Code | Engine ID | Module Path | Core Computation |
|---|---|---|---|
| `ENG-001` | `ENGINE_001` | `engines/statistical/index.ts` | Descriptive sample/population moments, Profit Factor, expectancy baseline |
| `ENG-002` | `ENGINE_002` | `engines/probability/index.ts` | Unconditional & conditional win/loss/BE probabilities by regime/session/TF |
| `ENG-003` | `ENGINE_003` | `engines/expectancy/index.ts` | Gross vs Net Expectancy, R-multiple expectancy, geometric edge |
| `ENG-004` | `ENGINE_004` | `engines/distribution/index.ts` | Skewness (`G1`), Excess Kurtosis (`G2`), Jarque-Bera, empirical quantiles |
| `ENG-005` | `ENGINE_005` | `engines/volatility/index.ts` | Downside deviation, Sharpe, Sortino, MAR, zero-variance safe nulls |
| `ENG-006` | `ENGINE_006` | `engines/drawdown/index.ts` | Peak-to-trough drawdown curve, episode durations, Ulcer Index, Calmar |
| `ENG-007` | `ENGINE_007` | `engines/losing-streak/index.ts` | Exact IID DP recurrence + Markov dependence-adjusted loss streaks |
| `ENG-008` | `ENGINE_008` | `engines/winning-streak/index.ts` | Exact IID DP recurrence + dependence-adjusted winning streaks |
| `ENG-009` | `ENGINE_009` | `engines/monte-carlo/index.ts` | Seeded Mulberry32 IID, Circular/Stationary Block, Normal, Student-t, MCSE |
| `ENG-010` | `ENGINE_010` | `engines/risk-of-ruin/index.ts` | 25%/30%/50%/100% ruin hitting-time probability under net & stressed returns |
| `ENG-011` | `ENGINE_011` | `engines/var/index.ts` | Historical, Parametric Normal, Cornish-Fisher, and Monte Carlo VaR (95/99/99.5%) |
| `ENG-012` | `ENGINE_012` | `engines/cvar/index.ts` | Coherent Acerbi-Tasche Expected Shortfall guaranteeing `CVaR >= VaR` |
| `ENG-013` | `ENGINE_013` | `engines/tail-risk/index.ts` | Hill tail index, Peaks-Over-Threshold severity, gap/slippage stress shocks |
| `ENG-014` | `ENGINE_014` | `engines/correlation/index.ts` | Pearson, Spearman, Kendall tau, rolling correlation, stress breakdown |
| `ENG-015` | `ENGINE_015` | `engines/dependence/index.ts` | Lag 1–5 ACF, Ljung-Box Q, Wald-Wolfowitz runs test, loss cluster ratio |
| `ENG-016` | `ENGINE_016` | `engines/out-of-sample/index.ts` | Strict chronological IS/OOS split & decay diagnostics |
| `ENG-017` | `ENGINE_017` | `engines/walk-forward/index.ts` | Rolling & Anchored fold matrix and parameter consistency |
| `ENG-018` | `ENGINE_018` | `engines/parameter-sensitivity/index.ts` | Neighbor gradient, plateau fraction, cliff-risk alerts |
| `ENG-019` | `ENGINE_019` | `engines/overfitting/index.ts` | Composite overfitting score across decay, complexity, sensitivity & luck |
| `ENG-020` | `ENGINE_020` | `engines/look-ahead-bias/index.ts` | Temporal causality check (`feature_available_ts <= signal_ts <= open_ts <= close_ts`) |
| `ENG-021` | `ENGINE_021` | `engines/data-snooping/index.ts` | Tested trial count penalty & reality-check bootstrap |
| `ENG-022` | `ENGINE_022` | `engines/multiple-testing/index.ts` | Bonferroni, Holm-Bonferroni, Benjamini-Hochberg FDR, DSR, PBO |
| `ENG-023` | `ENGINE_023` | `engines/confidence/index.ts` | t-CI, bootstrap CI, Beta-Binomial credible interval, power & MDE |
| `ENG-024` | `ENGINE_024` | `engines/regime-risk/index.ts` | Regime, session, and ATR volatility stratified performance & tail risk |
| `ENG-025` | `ENGINE_025` | `engines/non-normal/index.ts` | Normal QQ deviation, excess kurtosis & Gaussian model inadequacy alerts |
| `ENG-026` | `ENGINE_026` | `engines/robustness/index.ts` | Leave-top-N-trades-out fragility, cost multipliers, noise perturbations |
| `ENG-027` | `ENGINE_027` | `engines/transaction-cost/index.ts` | Gross-to-net edge bridge (`ACTUAL`/`ESTIMATED`/`ASSUMED`) & breakeven multiplier |
| `ENG-028` | `ENGINE_028` | `engines/model-validation/index.ts` | Stationarity/IID/normality/cost assumption matrix & drift tracking |
| `ENG-029` | `ENGINE_029` | `engines/independent-recalculation/index.ts` | Dual-path Kahan summation verification enforcing zero unexplained delta |
| `ENG-030` | `ENGINE_030` | `engines/reporting/index.ts` | Cryptographically hashed institutional evidence packs & escalation triggers |

---

## 3. Data & Execution Flow Invariants
1. **Standardized Output Envelope:** Every engine returns `EngineOutputEnvelope<T>` containing `engineId`, `status` (`SUCCESS` | `INSUFFICIENT_DATA` | `BLOCKED` | `FAILED`), `assumptions`, `limitations`, `warnings`, `datasetHash`, `specHash`, `computedAtIso`, and `metrics`.
2. **Fail-Closed Specification Validation:** Unverified `centConversionFactor`, `contractSizeOz`, `tickSize`, or `pipSize` yields `BLOCKED_UNVERIFIED` and prevents dataset confirmation.
3. **Immutable Hash-Chained Audit Log:** SQLite triggers `trg_emp012_audit_no_update` and `trg_emp012_audit_no_delete` enforce append-only SHA-256 hash chaining (`previous_hash` -> `event_hash`).
