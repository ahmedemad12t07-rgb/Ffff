from typing import Any, Dict, List

def detect_sweeps_and_breakouts(
    candles: List[Dict[str, Any]],
    levels: List[Dict[str, Any]],
    atr_estimate: float = 2.0,
) -> List[Dict[str, Any]]:
    events: List[Dict[str, Any]] = []
    atr = max(atr_estimate, 0.01)
    for lv in levels:
        start = int(lv["availability_bar"]) + 1
        lvl_price = float(lv["price"])
        side = lv["level_type"]
        for i in range(start, len(candles)):
            c = candles[i]
            hi, lo, cl = float(c["high"]), float(c["low"]), float(c["close"])
            if side == "BSL" and hi > lvl_price:
                depth = max(0.0, hi - lvl_price)
                norm = round(depth / atr, 4)
                cat = "SWEEP" if cl <= lvl_price + 0.05 * atr else "BREAKOUT"
                events.append({
                    "level_type": side,
                    "level_price": lvl_price,
                    "bar_index": i,
                    "timestamp": c["timestamp"],
                    "category": cat,
                    "state": "CONFIRMED" if cat == "SWEEP" else "CANDIDATE",
                    "bsl_depth": round(depth, 4),
                    "ssl_depth": 0.0,
                    "normalized_depth": norm,
                })
                break
            if side == "SSL" and lo < lvl_price:
                depth = max(0.0, lvl_price - lo)
                norm = round(depth / atr, 4)
                cat = "SWEEP" if cl >= lvl_price - 0.05 * atr else "BREAKOUT"
                events.append({
                    "level_type": side,
                    "level_price": lvl_price,
                    "bar_index": i,
                    "timestamp": c["timestamp"],
                    "category": cat,
                    "state": "CONFIRMED" if cat == "SWEEP" else "CANDIDATE",
                    "bsl_depth": 0.0,
                    "ssl_depth": round(depth, 4),
                    "normalized_depth": norm,
                })
                break
    return events
