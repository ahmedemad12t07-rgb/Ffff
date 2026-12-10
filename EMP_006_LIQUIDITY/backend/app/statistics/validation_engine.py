from typing import List

def compute_brier_and_bonferroni(probs: List[float], outcomes: List[int], p_values: List[float], alpha: float = 0.05) -> dict:
    n = len(probs)
    brier = round(sum((p - y) ** 2 for p, y in zip(probs, outcomes)) / n, 4) if n > 0 else None
    m = max(1, len(p_values))
    bonf_alpha = round(alpha / m, 5)
    return {
        "brier_score": brier,
        "hypotheses_tested": len(p_values),
        "bonferroni_alpha": bonf_alpha,
        "bonferroni_rejected": sum(1 for pv in p_values if pv <= bonf_alpha),
    }
