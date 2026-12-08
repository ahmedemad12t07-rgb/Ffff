import math
from typing import List, Dict, Any
import numpy as np
import pandas as pd
from scipy import stats


def validate_statistical_returns(returns: List[float], risk_free_annual: float = 0.0) -> Dict[str, Any]:
    arr = np.asarray(returns, dtype=float)
    n = int(arr.size)
    if n == 0:
        return {"trade_count": 0, "insufficient_sample": True, "sharpe": 0.0}

    mean_r = float(np.mean(arr))
    std_r = float(np.std(arr, ddof=1)) if n > 1 else 0.0
    downside = arr[arr < 0]
    down_std = float(np.sqrt(np.mean(np.square(downside)))) if downside.size > 0 else 0.0

    rf_per_trade = risk_free_annual / max(1, n)
    excess = mean_r - rf_per_trade
    sharpe = (excess / std_r) * math.sqrt(n) if std_r > 1e-12 else 0.0
    sortino = (excess / down_std) * math.sqrt(n) if down_std > 1e-12 else sharpe

    var_95 = float(np.percentile(arr, 5))
    tail = arr[arr <= var_95]
    cvar_95 = float(np.mean(tail)) if tail.size > 0 else var_95

    se = std_r / math.sqrt(n) if n > 1 else 0.0
    t_crit = float(stats.t.ppf(0.975, df=max(1, n - 1))) if n > 1 else 1.96

    return {
        "trade_count": n,
        "insufficient_sample": n < 30,
        "mean_return": round(mean_r, 6),
        "std_return": round(std_r, 6),
        "sharpe": round(sharpe, 4),
        "sortino": round(sortino, 4),
        "var_95": round(var_95, 4),
        "cvar_95": round(cvar_95, 4),
        "skewness": round(float(stats.skew(arr, bias=False)) if n > 2 else 0.0, 4),
        "kurtosis": round(float(stats.kurtosis(arr, bias=False)) if n > 3 else 0.0, 4),
        "mean_ci_95_low": round(mean_r - t_crit * se, 6),
        "mean_ci_95_high": round(mean_r + t_crit * se, 6),
    }


def run_monte_carlo_bootstrap(
    pnls: List[float],
    simulations: int = 1000,
    block_size: int = 3,
    seed: int = 42,
    initial_equity: float = 10000.0,
) -> Dict[str, Any]:
    rng = np.random.default_rng(seed)
    arr = np.asarray(pnls, dtype=float)
    n = int(arr.size)
    if n < 2:
        raise ValueError("At least 2 trades required for Monte Carlo resampling")

    final_equities = np.empty(simulations, dtype=float)
    max_drawdowns = np.empty(simulations, dtype=float)
    b = max(1, min(n, block_size))

    for i in range(simulations):
        sampled = []
        while len(sampled) < n:
            idx = int(rng.integers(0, n))
            for j in range(b):
                sampled.append(arr[(idx + j) % n])
                if len(sampled) >= n:
                    break
        eq_curve = initial_equity + np.cumsum(sampled)
        peaks = np.maximum.accumulate(np.insert(eq_curve, 0, initial_equity))[1:]
        dds = np.where(peaks > 0, (peaks - eq_curve) / peaks * 100.0, 100.0)
        final_equities[i] = eq_curve[-1]
        max_drawdowns[i] = float(np.max(dds))

    return {
        "simulations": simulations,
        "seed": seed,
        "p5_final_equity": round(float(np.percentile(final_equities, 5)), 2),
        "p50_final_equity": round(float(np.percentile(final_equities, 50)), 2),
        "p95_final_equity": round(float(np.percentile(final_equities, 95)), 2),
        "p95_max_dd_pct": round(float(np.percentile(max_drawdowns, 95)), 2),
        "ruin_probability": round(float(np.mean(final_equities <= initial_equity * 0.5)), 4),
    }


def compute_deflated_sharpe_and_pbo(is_sharpes: List[float], oos_sharpes: List[float], sample_trades: int) -> Dict[str, Any]:
    is_arr = np.asarray(is_sharpes, dtype=float)
    oos_arr = np.asarray(oos_sharpes, dtype=float)
    m = int(is_arr.size)
    if m < 2 or is_arr.size != oos_arr.size:
        return {"deflated_sharpe_ratio": 0.0, "pbo": 1.0, "overfitting_warning": True}

    best_idx = int(np.argmax(is_arr))
    best_sr = float(is_arr[best_idx])
    std_sr = float(np.std(is_arr, ddof=1))
    expected_max = std_sr * math.sqrt(2.0 * math.log(max(2, m))) if std_sr > 1e-9 else 0.0
    sr_se = math.sqrt((1.0 + 0.5 * best_sr * best_sr) / max(2, sample_trades - 1))
    dsr = float(stats.norm.cdf((best_sr - expected_max) / sr_se)) if sr_se > 1e-9 else 0.0

    df = pd.DataFrame({"is": is_arr, "oos": oos_arr}).sort_values("is", ascending=False)
    top_q = df.head(max(1, math.ceil(m * 0.25)))
    median_oos = float(np.median(oos_arr))
    pbo = float(np.mean(top_q["oos"] <= median_oos))

    return {
        "deflated_sharpe_ratio": round(dsr, 4),
        "pbo": round(pbo, 4),
        "overfitting_warning": dsr < 0.5 or pbo >= 0.5 or float(oos_arr[best_idx]) <= 0.0,
    }
