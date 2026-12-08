# EMP-003 TITAN SUPREME — System Architecture

## 1. Identity & Authority
- **Institution**: SUPREME GOLD AI INSTITUTION
- **Employee ID**: EMP-003 (`TITAN SUPREME`)
- **Title**: Support, Resistance & Supply-Demand Intelligence
- **Direct Manager**: `MGR-001` — Director of Market Intelligence
- **Executive Supervisor**: `CEO-001`
- **Independent Audit Authority**: `MGR-004` (`AUDITOR`)
- **Instrument & Timeframes**: `XAUUSD` (`M15` primary; `H1`, `H4` supporting)
- **Execution Authority**: `ZERO_EXECUTION_READ_ONLY` (Zero order routing, zero lot sizing, zero broker execution APIs)

## 2. Nine Engineering Units
1. **Zone Discovery & Formation**: Causal swing pivots (`kLeft=3, kRight=3`, deterministic plateau tie handling, `KnownAtTime = i+3 close`), Support/Resistance, `RBD/DBR/RBR/DBD` (`base 1..6 <= 0.80 ATR`, `departure >= 1.50 ATR`, `ClosePathEfficiency >= 0.55`), rejected candidate retention, contextual-only psychological levels.
2. **Boundary & Geometry**: Strict `U > L`, `M = (L+U)/2`, `W = U-L`, `NW = W/ATR14`, signed & ATR-normalized distance, invalidation boundaries `L - alpha*ATR14` / `U + alpha*ATR14`, IoU clustering (`>= 0.50`) preserving `cluster_id` and `parent_zone_ids` while forbidding Supply/Demand merging.
3. **Strength & Evidence Evaluation**: Unweighted 8-component Evidence Vector `E(Z) = [R, D, F, A, P, V, S, Q]` and classifications `HIGH/MODERATE/LOW EVIDENCE | INSUFFICIENT DATA | INVALIDATED`.
4. **Independent Reaction & Lifecycle**: 7-state Reaction FSM requiring `1.0 ATR` and `2 completed bars` separation, decoupling Age, Freshness, and Mitigation (`MFE/MAE/MaxPenetration`).
5. **Breakout, Retest & Invalidation**: 2 consecutive completed closes beyond boundary + margin (`CONFIRMED_BREAKOUT`), `FAILED_BREAKOUT`, breakout-linked `RETEST`, `ROLE_REVERSAL`, non-deleting `INVALIDATED` zones, and quantitative acceptance/rejection metrics.
6. **Multi-Timeframe & Institutional Contracts**: Causal MTF sync (`KnownAtTime <= AnalysisTime`) preserving conflicts explicitly, validated inbound contracts (`EMP-001/002/004/006/010`) returning `NOT_AVAILABLE` when unconfigured, and controlled `@google/genai` (`gemini-4-hydrogen`) explainer.
7. **Quantitative Research & Calibration**: Multi-horizon (`5, 10, 20`), `AMBIGUOUS_INTRABAR`, Kaplan-Meier Survival, seeded Bootstrap CI, Bayesian Beta updating, Monte Carlo sensitivity, Regime segmentation, Baseline comparison, chronological `60/20/20` purged/embargoed walk-forward, BH FDR correction, and 5-target calibration (`INSUFFICIENT DATA` below `n=30`).
8. **Data, Registry & Reproducibility**: OHLC validation, `FINAL` vs `PROVISIONAL` segregation, Wilder `ATR(14)` unavailable blocking, SHA-256 dataset/config/output fingerprints, immutable zone/dataset versions.
9. **Governance, RBAC, Monitoring & Audit**: 5 official roles (`CEO`, `MGR_001`, `EMP_003`, `AUDITOR`, `VIEWER`), CSV formula sanitization, drift alerts, pipeline pause control, SHA-256 chained `emp003_audit_logs`, 38-field report, and 18-item Capability Reality Ledger.
