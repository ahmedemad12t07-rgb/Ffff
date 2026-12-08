from app.quant_core import (
    compute_deflated_sharpe_and_pbo,
    run_monte_carlo_bootstrap,
    validate_statistical_returns,
)


def test_statistical_validation_low_sample_flagged():
    res = validate_statistical_returns([0.4, -0.2, 0.5, 0.1, -0.1])
    assert res["trade_count"] == 5
    assert res["insufficient_sample"] is True


def test_monte_carlo_deterministic_seed():
    r1 = run_monte_carlo_bootstrap([25.0, -10.0, 40.0, -15.0, 30.0], simulations=200, seed=99)
    r2 = run_monte_carlo_bootstrap([25.0, -10.0, 40.0, -15.0, 30.0], simulations=200, seed=99)
    assert r1 == r2


def test_dsr_pbo_detects_overfit():
    res = compute_deflated_sharpe_and_pbo([2.5, 2.1, 1.9, 1.8], [-0.4, 0.1, 0.2, 0.3], 40)
    assert res["overfitting_warning"] is True
