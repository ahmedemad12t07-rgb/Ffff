# OHLC & Zone Data Contracts

## OHLC Candle Contract
- **Instrument**: Strictly `XAUUSD` (non-XAUUSD inputs rejected with `ERR_UNSUPPORTED_SYMBOL`).
- **Timeframes**: `M15`, `H1`, `H4`.
- **Timestamps**: UTC ISO-8601 (`timestamp_utc`, `candle_close_time`). Out-of-order, missing, duplicate, or invalid timestamps are explicitly detected and never silently interpolated.
- **OHLC Invariants**: `open, high, low, close` finite `> 0`; `high >= max(open, close)`; `low <= min(open, close)`.
- **Completeness**: `FINAL` vs `PROVISIONAL`. `PROVISIONAL` candles never compute `ATR(14)`, never confirm zones, and never enter final quantitative research.
- **Volume**: Spot XAUUSD volume tagged `TICK_VOLUME_NOT_EXCHANGE_VOLUME` or `NONE`.

## Zone Geometry Contract
- `upper_boundary > lower_boundary` strictly enforced.
- `midpoint = (lower_boundary + upper_boundary) / 2`
- `width = upper_boundary - lower_boundary`
- `normalized_width = width / atr_at_creation`
- `invalidation_boundary = lower_boundary - alpha * atr_at_creation` (Demand/Support) or `upper_boundary + alpha * atr_at_creation` (Supply/Resistance).
- `origin_tag`: `REAL_DATA | IMPORTED_HISTORICAL | SIMULATED_RESEARCH | UNAVAILABLE`.
