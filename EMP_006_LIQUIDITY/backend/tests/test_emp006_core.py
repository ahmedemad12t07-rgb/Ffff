import unittest
from app.liquidity.reference_detector import compute_epsilon, detect_causal_swings_and_equal_levels
from app.events.event_detector import detect_sweeps_and_breakouts
from app.behavior.post_event import compute_bar_ratios
from app.statistics.validation_engine import compute_brier_and_bonferroni

class TestEmp006PythonUnits(unittest.TestCase):
    def test_epsilon_formula_and_zero_range_body_ratio(self):
        self.assertEqual(compute_epsilon(2.0, tick_size=0.01, alpha=0.15, epsilon_cap=1.25), 0.3)
        ratios = compute_bar_ratios({"open": 2900.0, "high": 2900.0, "low": 2900.0, "close": 2900.0}, atr=2.0)
        self.assertEqual(ratios["body_ratio"], 0.0)

    def test_causal_swing_availability_delay(self):
        candles = []
        for i in range(25):
            hi = 2920.0 if i == 10 else 2910.0 + (i % 3)
            lo = 2895.0 if i == 15 else 2900.0 + (i % 3)
            candles.append({"timestamp": f"2025-03-01T0{i%10}:00:00Z", "open": 2905.0, "high": hi, "low": lo, "close": 2906.0})
        lvls = detect_causal_swings_and_equal_levels(candles)
        self.assertTrue(all(l["availability_bar"] == l["creation_bar"] + 3 for l in lvls))
        evts = detect_sweeps_and_breakouts(candles, lvls, atr_estimate=2.0)
        self.assertIsInstance(evts, list)

    def test_brier_and_bonferroni(self):
        res = compute_brier_and_bonferroni([0.8, 0.2], [1, 0], [0.005, 0.2], alpha=0.05)
        self.assertEqual(res["brier_score"], 0.04)
        self.assertEqual(res["bonferroni_alpha"], 0.025)
        self.assertEqual(res["bonferroni_rejected"], 1)

if __name__ == "__main__":
    unittest.main()
