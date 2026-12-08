"""
EMP-004 TITAN SUPREME — Independent Python Reference Formulas (v1.0.0)
Pure Python 3.11+ deterministic reference implementations for cross-language parity
against TypeScript core (/emp004/src/quant-core/indicators/mathCore.ts).
"""

from __future__ import annotations
import math
from typing import Dict, List, Optional


def round6(v: float) -> float:
    return round(v, 6)


def round_half_up(v: float) -> int:
    return int(math.floor(v + 0.5))


def sma(values: List[Optional[float]], period: int) -> List[Optional[float]]:
    out: List[Optional[float]] = [None] * len(values)
    if period <= 0:
        return out
    for i in range(period - 1, len(values)):
        window = values[i - period + 1 : i + 1]
        if all(v is not None and math.isfinite(v) for v in window):
            out[i] = sum(float(v) for v in window) / period
    return out


def ema(values: List[Optional[float]], period: int) -> List[Optional[float]]:
    out: List[Optional[float]] = [None] * len(values)
    if period <= 0 or len(values) < period:
        return out
    alpha = 2.0 / (period + 1.0)
    # Find first valid contiguous window of length `period`
    start_idx = -1
    for i in range(period - 1, len(values)):
        window = values[i - period + 1 : i + 1]
        if all(v is not None and math.isfinite(v) for v in window):
            start_idx = i
            out[i] = sum(float(v) for v in window) / period
            break
    if start_idx == -1:
        return out
    for i in range(start_idx + 1, len(values)):
        v = values[i]
        prev = out[i - 1]
        if v is None or not math.isfinite(v) or prev is None:
            out[i] = None
        else:
            out[i] = alpha * float(v) + (1.0 - alpha) * prev
    return out


def wma(values: List[Optional[float]], period: int) -> List[Optional[float]]:
    out: List[Optional[float]] = [None] * len(values)
    if period <= 0:
        return out
    denom = period * (period + 1) / 2.0
    for i in range(period - 1, len(values)):
        window = values[i - period + 1 : i + 1]
        if all(v is not None and math.isfinite(v) for v in window):
            weighted = sum(float(window[k]) * (k + 1) for k in range(period))
            out[i] = weighted / denom
    return out


def hma(values: List[Optional[float]], period: int) -> List[Optional[float]]:
    n = max(1, int(period))
    half_n = max(1, int(math.floor(n / 2.0)))
    sqrt_n = max(1, round_half_up(math.sqrt(n)))
    w_half = wma(values, half_n)
    w_full = wma(values, n)
    diff: List[Optional[float]] = [
        2.0 * w_half[i] - w_full[i] if (w_half[i] is not None and w_full[i] is not None) else None
        for i in range(len(values))
    ]
    return wma(diff, sqrt_n)


def rsi_wilder(closes: List[float], period: int = 14) -> List[Dict[str, object]]:
    n = len(closes)
    out: List[Dict[str, object]] = [{"value": None, "state": "WARMUP"} for _ in range(n)]
    if n <= period:
        return out
    gains = [0.0] * n
    losses = [0.0] * n
    for i in range(1, n):
        d = closes[i] - closes[i - 1]
        gains[i] = d if d > 0 else 0.0
        losses[i] = -d if d < 0 else 0.0

    avg_gain = sum(gains[1 : period + 1]) / period
    avg_loss = sum(losses[1 : period + 1]) / period

    def classify(ag: float, al: float) -> Dict[str, object]:
        if ag == 0.0 and al == 0.0:
            return {"value": None, "state": "UNDEFINED_FLAT"}
        if al == 0.0:
            return {"value": 100.0, "state": "EXTREME_UP"}
        rs = ag / al
        val = 100.0 - (100.0 / (1.0 + rs))
        return {"value": val, "state": "VALID"}

    out[period] = classify(avg_gain, avg_loss)
    for i in range(period + 1, n):
        avg_gain = (avg_gain * (period - 1) + gains[i]) / period
        avg_loss = (avg_loss * (period - 1) + losses[i]) / period
        out[i] = classify(avg_gain, avg_loss)
    return out


def true_range(candles: List[Dict[str, float]]) -> List[float]:
    out: List[float] = []
    for i, c in enumerate(candles):
        hl = c["high"] - c["low"]
        if i == 0:
            out.append(hl)
        else:
            pc = candles[i - 1]["close"]
            out.append(max(hl, abs(c["high"] - pc), abs(c["low"] - pc)))
    return out


def atr_wilder(candles: List[Dict[str, float]], period: int = 14) -> List[Optional[float]]:
    tr = true_range(candles)
    out: List[Optional[float]] = [None] * len(candles)
    if len(candles) < period:
        return out
    prev = sum(tr[:period]) / period
    out[period - 1] = prev
    for i in range(period, len(candles)):
        prev = (prev * (period - 1) + tr[i]) / period
        out[i] = prev
    return out


def dmi_adx(candles: List[Dict[str, float]], period: int = 14) -> List[Dict[str, Optional[float]]]:
    n = len(candles)
    out: List[Dict[str, Optional[float]]] = [
        {"plusDi": None, "minusDi": None, "dx": None, "adx": None} for _ in range(n)
    ]
    if n < 2 * period:
        return out

    tr = true_range(candles)
    plus_dm = [0.0] * n
    minus_dm = [0.0] * n
    for i in range(1, n):
        up = candles[i]["high"] - candles[i - 1]["high"]
        dn = candles[i - 1]["low"] - candles[i]["low"]
        plus_dm[i] = up if (up > dn and up > 0) else 0.0
        minus_dm[i] = dn if (dn > up and dn > 0) else 0.0

    sm_tr = sum(tr[1 : period + 1])
    sm_pdm = sum(plus_dm[1 : period + 1])
    sm_mdm = sum(minus_dm[1 : period + 1])

    dx_vals: List[float] = []
    for i in range(period, n):
        if i > period:
            sm_tr = sm_tr - (sm_tr / period) + tr[i]
            sm_pdm = sm_pdm - (sm_pdm / period) + plus_dm[i]
            sm_mdm = sm_mdm - (sm_mdm / period) + minus_dm[i]
        pdi = 0.0 if sm_tr <= 0 else (100.0 * sm_pdm) / sm_tr
        mdi = 0.0 if sm_tr <= 0 else (100.0 * sm_mdm) / sm_tr
        denom = pdi + mdi
        dx = 0.0 if denom <= 0 else (100.0 * abs(pdi - mdi)) / denom
        dx_vals.append(dx)
        out[i]["plusDi"] = pdi
        out[i]["minusDi"] = mdi
        out[i]["dx"] = dx
        if i == 2 * period - 1:
            out[i]["adx"] = sum(dx_vals[:period]) / period
        elif i > 2 * period - 1:
            prev_adx = out[i - 1]["adx"]
            if prev_adx is not None:
                out[i]["adx"] = ((prev_adx * (period - 1)) + dx) / period
    return out


def bollinger(closes: List[float], period: int = 20, k: float = 2.0) -> List[Dict[str, Optional[float]]]:
    out: List[Dict[str, Optional[float]]] = [
        {"mid": None, "upper": None, "lower": None} for _ in range(len(closes))
    ]
    for i in range(period - 1, len(closes)):
        w = closes[i - period + 1 : i + 1]
        mean = sum(w) / period
        var = sum((x - mean) ** 2 for x in w) / period  # explicit ddof=0
        std = math.sqrt(var)
        out[i] = {"mid": mean, "upper": mean + k * std, "lower": mean - k * std}
    return out


def historical_volatility(closes: List[float], period: int = 20, bars_per_year: int = 252 * 96) -> List[Optional[float]]:
    out: List[Optional[float]] = [None] * len(closes)
    log_rets: List[Optional[float]] = [None] * len(closes)
    for i in range(1, len(closes)):
        if closes[i] > 0 and closes[i - 1] > 0:
            log_rets[i] = math.log(closes[i] / closes[i - 1])
    for i in range(period, len(closes)):
        w = log_rets[i - period + 1 : i + 1]
        if all(x is not None for x in w):
            vals = [float(x) for x in w]
            mean = sum(vals) / period
            var = sum((x - mean) ** 2 for x in vals) / (period - 1)  # ddof=1
            out[i] = math.sqrt(var) * math.sqrt(bars_per_year)
    return out


def realized_volatility(closes: List[float], window: int = 20) -> List[Optional[float]]:
    out: List[Optional[float]] = [None] * len(closes)
    log_rets: List[Optional[float]] = [None] * len(closes)
    for i in range(1, len(closes)):
        if closes[i] > 0 and closes[i - 1] > 0:
            log_rets[i] = math.log(closes[i] / closes[i - 1])
    for i in range(window, len(closes)):
        w = log_rets[i - window + 1 : i + 1]
        if all(x is not None for x in w):
            out[i] = math.sqrt(sum(float(x) ** 2 for x in w))
    return out
