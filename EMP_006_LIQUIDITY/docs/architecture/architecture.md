# EMP-006 – Architecture & Core Units (v3.0)

1. **UNIT 01 (Liquidity Reference Intelligence)**: Causal swings (`creation_time` vs `confirmation_time` vs `availability_time`), BSL/SSL, EQH/EQL (`D <= min(cap, max(tick_size, alpha*ATR))`), PDH/PDL, PWH/PWL, Session H/L, Internal/External, Range H/L/Midpoint, Zone clustering preserving `origin_reference_ids`.
2. **UNIT 02 (Liquidity Event Detection)**: `BSL_Depth`, `SSL_Depth`, `Normalized_Depth = Depth / ATR`, Sweep vs Breakout vs Failed Breakout vs Reclaim/Rejection/Repeated/Overlap, `INTRABAR_AMBIGUOUS -> UNVERIFIABLE`, append-only 6-state machine.
3. **UNIT 03 (Post-Event Behavior)**: `Range Ratio`, `Body Ratio` (zero-range guarded), Displacement, blocked incomplete observation windows, signed MFE/MAE with timestamps, FVG/Void, Inducement/Magnet tagged `RESEARCH_HYPOTHESIS`.
4. **UNIT 04 (Multi-Timeframe Confluence)**: H4/H1/M15 completion, cross-TF matching, shared-origin deduplication, conflict detection, dependency graph.
5. **UNIT 05 (Gold Microstructure)**: Bid/Ask spread, quote timestamp sync, anomaly z-scores, tick-volume non-exchange disclaimer, COMEX vs spot isolation, Order Book `UNVERIFIABLE` rule.
6. **UNIT 06 (Quantitative Validation)**: Precision, Recall (`null` if unlabeled), FPR, 4 mandatory baselines, Block Bootstrap CIs, calibrated Brier/ECE, Training/Validation/OOS/Walk-Forward splits, Bonferroni & Benjamini-Hochberg, PSI Drift, zero lookahead audit.
7. **UNIT 07 & 08 (Governance, Storage, Contracts, Reports)**: SQLite immutable tables + triggers, Firestore hardened rules, local artifacts (`TEMP_LOCAL_GCS_NOT_BOUND`), 11 institutional contracts, 15-section CSV + binary PDF 1.4 reports.
