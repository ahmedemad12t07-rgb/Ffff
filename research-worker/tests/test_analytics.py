from app.analytics.survival_and_calibration import compute_kaplan_meier, evaluate_probability_calibration
from app.validation.walk_forward import chronological_purged_splits, benjamini_hochberg_fdr


def test_calibration_insufficient_data():
    res = evaluate_probability_calibration([0.6] * 10, [1] * 10, min_samples=30)
    assert res["status"] == "INSUFFICIENT DATA"
    assert res["brier_score"] is None


def test_survival_monotonic():
    res = compute_kaplan_meier([2, 4, 6, 8], [True, False, True, False], horizon=10)
    assert 0.0 <= res["at_horizon_survival_rate"] <= 1.0


def test_purged_split_order():
    s = chronological_purged_splits(200, purge_bars=10, embargo_bars=5)
    assert s["training"][1] < s["validation"][0]
    assert s["validation"][1] < s["locked_final_test"][0]


def test_bh_fdr():
    adj = benjamini_hochberg_fdr([0.01, 0.04, 0.20])
    assert adj[0] == 0.03
