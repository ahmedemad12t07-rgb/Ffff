from typing import Any, Dict, List

def compute_epsilon(atr: float, tick_size: float = 0.01, alpha: float = 0.15, epsilon_cap: float = 1.25) -> float:
    return round(min(epsilon_cap, max(tick_size, alpha * atr)), 4)

def detect_causal_swings_and_equal_levels(
    candles: List[Dict[str, Any]],
    left_w: int = 3,
    right_w: int = 3,
    tick_size: float = 0.01,
    alpha: float = 0.15,
    epsilon_cap: float = 1.25,
) -> List[Dict[str, Any]]:
    levels: List[Dict[str, Any]] = []
    n = len(candles)
    for i in range(left_w, max(left_w, n - right_w)):
        h = float(candles[i]["high"])
        l = float(candles[i]["low"])
        is_sh = all(float(candles[k]["high"]) < h for k in range(i - left_w, i + right_w + 1) if k != i)
        is_sl = all(float(candles[k]["low"]) > l for k in range(i - left_w, i + right_w + 1) if k != i)
        avail_idx = i + right_w
        if is_sh:
            levels.append({
                "level_type": "BSL",
                "price": h,
                "creation_bar": i,
                "confirmation_bar": avail_idx,
                "availability_bar": avail_idx,
                "availability_time": candles[avail_idx]["timestamp"],
            })
        if is_sl:
            levels.append({
                "level_type": "SSL",
                "price": l,
                "creation_bar": i,
                "confirmation_bar": avail_idx,
                "availability_bar": avail_idx,
                "availability_time": candles[avail_idx]["timestamp"],
            })
    return levels
