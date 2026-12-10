from typing import Any, Dict, List

def validate_candles_strict(candles: List[Dict[str, Any]]) -> Dict[str, Any]:
    issues: List[Dict[str, Any]] = []
    seen_ts = set()
    domains = set()
    prev_ts = None

    for idx, c in enumerate(candles):
        ts = c.get("timestamp")
        o, h, l, cl = float(c["open"]), float(c["high"]), float(c["low"]), float(c["close"])
        if ts in seen_ts:
            issues.append({"code": "DUPLICATE_TIMESTAMP", "bar": idx})
        seen_ts.add(ts)
        if prev_ts is not None and str(ts) < str(prev_ts):
            issues.append({"code": "UNSORTED_TIMESTAMP", "bar": idx})
        if h < max(o, cl) or l > min(o, cl) or h < l:
            issues.append({"code": "INVALID_OHLC", "bar": idx})
        bid, ask = c.get("bid"), c.get("ask")
        if bid is not None and ask is not None and float(ask) < float(bid):
            issues.append({"code": "INVERTED_BID_ASK", "bar": idx})
        domains.add(c.get("feed_domain", "SPOT_XAUUSD"))
        prev_ts = ts

    if len(domains) > 1:
        issues.append({"code": "COMEX_SPOT_MIXED", "bar": None})

    status = "BLOCKED" if (len(candles) < 15 or len(issues) > 0) else "VALID"
    return {"quality_status": status, "candle_count": len(candles), "issues": issues}
