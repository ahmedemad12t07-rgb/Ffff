from typing import List, Optional
import numpy as np


def compute_kaplan_meier(durations: List[int], events: List[bool], horizon: int) -> dict:
    """Deterministic Kaplan-Meier survival estimator with right-censoring."""
    if not durations or len(durations) != len(events):
        return {"at_horizon_survival_rate": 0.0, "median_survival_bars": None, "curve": []}

    s = 1.0
    median_bar: Optional[int] = None
    curve = []
    arr_d = np.array(durations, dtype=int)
    arr_e = np.array(events, dtype=bool)

    for t in range(1, horizon + 1):
        at_risk = int(np.sum(arr_d >= t))
        ev_count = int(np.sum((arr_d == t) & arr_e))
        if at_risk > 0 and ev_count > 0:
            s *= 1.0 - (ev_count / at_risk)
        if median_bar is None and s <= 0.5:
            median_bar = t
        curve.append({"bar": t, "at_risk": at_risk, "events": ev_count, "survival": round(float(s), 4)})

    return {
        "at_horizon_survival_rate": round(float(s), 4),
        "median_survival_bars": median_bar,
        "curve": curve,
    }


def evaluate_probability_calibration(
    predicted_probs: List[float],
    observed_outcomes: List[int],
    min_samples: int = 30,
) -> dict:
    """Computes Brier Score, Log Loss, ECE and Base Rate; blocks under min_samples."""
    n = len(observed_outcomes)
    if n < min_samples or len(predicted_probs) != n:
        return {
            "status": "INSUFFICIENT DATA",
            "sample_size": n,
            "minimum_required": min_samples,
            "base_rate": None,
            "brier_score": None,
            "log_loss": None,
            "ece": None,
        }

    p = np.clip(np.array(predicted_probs, dtype=float), 1e-4, 1.0 - 1e-4)
    y = np.array(observed_outcomes, dtype=float)
    brier = float(np.mean((p - y) ** 2))
    log_loss = float(-np.mean(y * np.log(p) + (1.0 - y) * np.log(1.0 - p)))
    base_rate = float(np.mean(y))

    ece = 0.0
    for b in range(5):
        lo, hi = b * 0.2, (b + 1) * 0.2
        mask = (p >= lo) & (p <= hi if b == 4 else p < hi)
        cnt = int(np.sum(mask))
        if cnt > 0:
            ece += (cnt / n) * abs(float(np.mean(y[mask])) - float(np.mean(p[mask])))

    return {
        "status": "CALIBRATED",
        "sample_size": n,
        "minimum_required": min_samples,
        "base_rate": round(base_rate, 4),
        "brier_score": round(brier, 4),
        "log_loss": round(log_loss, 4),
        "ece": round(float(ece), 4),
    }
