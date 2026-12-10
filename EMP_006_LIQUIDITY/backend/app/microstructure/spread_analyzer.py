from typing import Any, Dict, List

def compute_spread_summary(candles: List[Dict[str, Any]]) -> Dict[str, Any]:
    spreads = [
        float(c["ask"]) - float(c["bid"])
        for c in candles
        if c.get("bid") is not None and c.get("ask") is not None and float(c["ask"]) >= float(c["bid"])
    ]
    return {
        "has_real_bid_ask": len(spreads) > 0,
        "mean_spread": round(sum(spreads) / len(spreads), 4) if spreads else None,
        "tick_volume_disclaimer": "Non-exchange tick volume; NOT COMEX futures contracts.",
        "order_book_status": "UNVERIFIABLE",
    }
