from typing import List


def chronological_purged_splits(total_bars: int, purge_bars: int, embargo_bars: int) -> dict:
    """Chronological 60/20/20 split with purging & embargo (zero future bleed)."""
    if total_bars < 40:
        raise ValueError("ERR_INSUFFICIENT_BARS: minimum 40 bars required")
    train_end = int(total_bars * 0.60)
    val_start = min(total_bars - 1, train_end + purge_bars + embargo_bars)
    val_end = int(total_bars * 0.80)
    test_start = min(total_bars - 1, val_end + purge_bars + embargo_bars)
    return {
        "training": [0, train_end],
        "validation": [val_start, val_end],
        "locked_final_test": [test_start, total_bars],
        "purge_bars": purge_bars,
        "embargo_bars": embargo_bars,
    }


def benjamini_hochberg_fdr(p_values: List[float]) -> List[float]:
    m = len(p_values)
    if m == 0:
        return []
    indexed = sorted(enumerate(p_values), key=lambda x: x[1])
    adjusted = [1.0] * m
    for rank, (orig_idx, p) in enumerate(indexed, start=1):
        adjusted[orig_idx] = min(1.0, round((p * m) / rank, 6))
    return adjusted
