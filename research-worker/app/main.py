import hmac
import os
from typing import List, Optional
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel
from app.analytics.survival_and_calibration import compute_kaplan_meier, evaluate_probability_calibration
from app.validation.walk_forward import chronological_purged_splits, benjamini_hochberg_fdr

app = FastAPI(title="EMP-003 TITAN SUPREME Statistical Worker", version="1.0.0")


def verify_worker_token(x_worker_token: Optional[str]) -> None:
    expected = os.getenv("RESEARCH_WORKER_TOKEN", "").strip()
    if not expected:
        raise HTTPException(status_code=503, detail="RESEARCH_WORKER_TOKEN is not configured (fail-closed)")
    if not x_worker_token or not hmac.compare_digest(x_worker_token, expected):
        raise HTTPException(status_code=401, detail="Unauthorized worker token")


class SurvivalRequest(BaseModel):
    durations: List[int]
    events: List[bool]
    horizon: int = 10


class CalibrationRequest(BaseModel):
    predicted_probs: List[float]
    observed_outcomes: List[int]
    min_samples: int = 30


class SplitRequest(BaseModel):
    total_bars: int
    purge_bars: int = 10
    embargo_bars: int = 5


@app.get("/health")
def health():
    return {
        "status": "OK",
        "service": "emp003-research-worker",
        "auth_configured": bool(os.getenv("RESEARCH_WORKER_TOKEN", "").strip()),
        "execution_authority": "NONE",
    }


@app.post("/survival")
def survival(req: SurvivalRequest, x_worker_token: Optional[str] = Header(default=None)):
    verify_worker_token(x_worker_token)
    return compute_kaplan_meier(req.durations, req.events, req.horizon)


@app.post("/calibration")
def calibration(req: CalibrationRequest, x_worker_token: Optional[str] = Header(default=None)):
    verify_worker_token(x_worker_token)
    return evaluate_probability_calibration(req.predicted_probs, req.observed_outcomes, req.min_samples)


@app.post("/splits")
def splits(req: SplitRequest, x_worker_token: Optional[str] = Header(default=None)):
    verify_worker_token(x_worker_token)
    try:
        return chronological_purged_splits(req.total_bars, req.purge_bars, req.embargo_bars)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/fdr")
def fdr(p_values: List[float], x_worker_token: Optional[str] = Header(default=None)):
    verify_worker_token(x_worker_token)
    return {"bh_adjusted": benjamini_hochberg_fdr(p_values)}
