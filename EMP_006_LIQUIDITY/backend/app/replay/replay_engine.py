from typing import Any, Dict, List

def replay_causal_filter(levels: List[Dict[str, Any]], events: List[Dict[str, Any]], cursor_bar: int, mode: str) -> Dict[str, Any]:
    if mode == "ONLINE":
        vis_lvl = [l for l in levels if int(l["availability_bar"]) <= cursor_bar]
        vis_evt = [e for e in events if int(e["bar_index"]) <= cursor_bar]
    else:
        vis_lvl = [l for l in levels if int(l["creation_bar"]) <= cursor_bar]
        vis_evt = [e for e in events if int(e["bar_index"]) <= cursor_bar]
    return {"mode": mode, "cursor_bar": cursor_bar, "levels": vis_lvl, "events": vis_evt}
