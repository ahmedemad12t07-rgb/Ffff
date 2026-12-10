from fastapi import Depends, FastAPI
from fastapi.responses import JSONResponse

from .core.config import settings
from .data.validator import validate_candles_strict
from .events.event_detector import detect_sweeps_and_breakouts
from .liquidity.reference_detector import detect_causal_swings_and_equal_levels
from .microstructure.spread_analyzer import compute_spread_summary
from .replay.replay_engine import replay_causal_filter
from .schemas.liquidity import AnalyzeDatasetRequest, ExecuteOrderForbiddenResponse
from .security.rbac import verify_worker_token

app = FastAPI(
    title="EMP-006 – TITAN LIQUIDITY SUPREME",
    version="3.0.0",
    description="Institutional XAUUSD Liquidity & Market Behavior Research Service (No Live Trading Authority).",
)

@app.get("/health")
def health():
    return {
        "status": "ok",
        "employee_id": settings.employee_id,
        "instrument": settings.instrument,
        "model_version": settings.model_version,
        "offline_build_mode": settings.offline_build_mode,
        "real_trading_prohibited": settings.real_trading_prohibited,
    }

@app.post("/execute-order", response_model=ExecuteOrderForbiddenResponse)
def forbid_live_order():
    return JSONResponse(
        status_code=403,
        content=ExecuteOrderForbiddenResponse().model_dump(),
    )

@app.post("/analyze")
def analyze_dataset(req: AnalyzeDatasetRequest, _auth: str = Depends(verify_worker_token)):
    raw = [c.model_dump() for c in req.candles]
    val = validate_candles_strict(raw)
    if val["quality_status"] == "BLOCKED":
        return JSONResponse(status_code=422, content={"error_code": "EMP006_DATA_QUALITY_BLOCKED", "validation": val})
    levels = detect_causal_swings_and_equal_levels(raw)
    events = detect_sweeps_and_breakouts(raw, levels)
    micro = compute_spread_summary(raw)
    replay = replay_causal_filter(levels, events, len(raw) - 1, req.mode)
    return {
        "dataset_id": req.dataset_id,
        "timeframe": req.timeframe,
        "validation": val,
        "levels_count": len(levels),
        "events_count": len(events),
        "microstructure": micro,
        "replay_summary": {"mode": replay["mode"], "visible_levels": len(replay["levels"])},
    }
