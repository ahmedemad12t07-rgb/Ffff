import json
import os
import sys
import unittest

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, BASE_DIR)

from formulas.indicators import (  # noqa: E402
    atr_wilder,
    bollinger,
    dmi_adx,
    ema,
    historical_volatility,
    hma,
    realized_volatility,
    rsi_wilder,
    sma,
    true_range,
    wma,
)


class TestEmp004PythonParity(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        fixture_path = os.path.join(BASE_DIR, "fixtures", "parity_fixtures.json")
        with open(fixture_path, "r", encoding="utf-8") as fh:
            cls.fixture = json.load(fh)

    def test_sma_ema_wma_hma_parity(self) -> None:
        closes = [c["close"] for c in self.fixture["candles"]]
        expected = self.fixture["expected"]
        self.assertAlmostEqual(sma(closes, 10)[-1], expected["sma10_last"], places=6)
        self.assertAlmostEqual(ema(closes, 10)[-1], expected["ema10_last"], places=6)
        self.assertAlmostEqual(wma(closes, 10)[-1], expected["wma10_last"], places=6)
        self.assertAlmostEqual(hma(closes, 16)[-1], expected["hma16_last"], places=6)

    def test_rsi_atr_adx_bb_hv_rv_parity(self) -> None:
        candles = self.fixture["candles"]
        closes = [c["close"] for c in candles]
        expected = self.fixture["expected"]
        self.assertAlmostEqual(rsi_wilder(closes, 14)[-1]["value"], expected["rsi14_last"], places=6)
        self.assertAlmostEqual(true_range(candles)[-1], expected["tr_last"], places=6)
        self.assertAlmostEqual(atr_wilder(candles, 14)[-1], expected["atr14_last"], places=6)
        adx_series = dmi_adx(candles, 14)
        self.assertIsNone(adx_series[26]["adx"])
        self.assertAlmostEqual(adx_series[27]["adx"], expected["adx14_idx27"], places=6)
        self.assertAlmostEqual(adx_series[-1]["adx"], expected["adx14_last"], places=6)
        bb = bollinger(closes, 20, 2.0)[-1]
        self.assertAlmostEqual(bb["upper"], expected["bb20_upper_last"], places=6)
        self.assertAlmostEqual(bb["lower"], expected["bb20_lower_last"], places=6)
        self.assertAlmostEqual(historical_volatility(closes, 20, 252 * 96)[-1], expected["hv20_m15_last"], places=6)
        self.assertAlmostEqual(realized_volatility(closes, 20)[-1], expected["rv20_last"], places=6)


if __name__ == "__main__":
    unittest.main()
