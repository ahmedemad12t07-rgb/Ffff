from typing import Any, Dict

def compute_bar_ratios(candle: Dict[str, Any], atr: float) -> Dict[str, float]:
    o, h, l, c = float(candle["open"]), float(candle["high"]), float(candle["low"]), float(candle["close"])
    full_range = h - l
    range_ratio = round(full_range / max(atr, 0.01), 4)
    body_ratio = 0.0 if full_range <= 1e-8 else round(abs(c - o) / full_range, 4)
    return {"range_ratio": range_ratio, "body_ratio": body_ratio}
