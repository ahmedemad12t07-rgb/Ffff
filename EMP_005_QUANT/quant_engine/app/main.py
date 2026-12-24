import hmac
import os
from typing import List, Optional
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
import numpy as np
import pandas as pd

from .quant_core import (
    compute_deflated_sharpe_and_pbo,
    run_monte_carlo_bootstrap,
    validate_statistical_returns,
)

app = FastAPI(title="EMP-005 TITAN QUANT SUPREME — Python Research Engine", version="3.0.0")


def verify_internal_token(x_token: Optional[str]) -> None:
    expected = os.getenv("EMP005_PYTHON_WORKER_TOKEN", "").strip()
    if not expected:
        raise HTTPException(status_code=503, detail="Worker token is not configured (fail-closed)")
    if not x_token or not hmac.compare_digest(x_token, expected):
        raise HTTPException(status_code=401, detail="Unauthorized internal worker token")


class StatsRequest(BaseModel):
    returns: List[float]
    risk_free_annual: float = 0.0


class MonteCarloRequest(BaseModel):
    pnls: List[float]
    simulations: int = Field(default=1000, ge=10, le=5000)
    block_size: int = Field(default=3, ge=1, le=50)
    seed: int = 42
    initial_equity: float = 10000.0


class OverfitRequest(BaseModel):
    is_sharpes: List[float]
    oos_sharpes: List[float]
    sample_trades: int = Field(default=50, ge=2)


class PortfolioCorrRequest(BaseModel):
    series_map: dict[str, List[float]]


@app.get("/health")
def health(x_emp005_internal_token: Optional[str] = Header(default=None)):
    verify_internal_token(x_emp005_internal_token)
    return {
        "service": "EMP-005-PYTHON-QUANT-ENGINE",
        "status": "HEALTHY",
        "no_live_trading_authority": True,
    }


@app.post("/v1/stats/validate")
def stats_validate(req: StatsRequest, x_emp005_internal_token: Optional[str] = Header(default=None)):
    verify_internal_token(x_emp005_internal_token)
    return validate_statistical_returns(req.returns, req.risk_free_annual)


@app.post("/v1/monte-carlo/run")
def mc_run(req: MonteCarloRequest, x_emp005_internal_token: Optional[str] = Header(default=None)):
    verify_internal_token(x_emp005_internal_token)
    return run_monte_carlo_bootstrap(req.pnls, req.simulations, req.block_size, req.seed, req.initial_equity)


@app.post("/v1/overfitting/dsr-pbo")
def dsr_pbo(req: OverfitRequest, x_emp005_internal_token: Optional[str] = Header(default=None)):
    verify_internal_token(x_emp005_internal_token)
    return compute_deflated_sharpe_and_pbo(req.is_sharpes, req.oos_sharpes, req.sample_trades)


@app.post("/v1/walk-forward/evaluate")
def wf_evaluate(req: StatsRequest, x_emp005_internal_token: Optional[str] = Header(default=None)):
    verify_internal_token(x_emp005_internal_token)
    arr = np.asarray(req.returns, dtype=float)
    half = max(1, len(arr) // 2)
    return {
        "is_stats": validate_statistical_returns(arr[:half].tolist(), req.risk_free_annual),
        "oos_stats": validate_statistical_returns(arr[half:].tolist(), req.risk_free_annual),
    }


@app.post("/v1/portfolio/correlate")
def portfolio_corr(req: PortfolioCorrRequest, x_emp005_internal_token: Optional[str] = Header(default=None)):
    verify_internal_token(x_emp005_internal_token)
    df = pd.DataFrame({k: pd.Series(v) for k, v in req.series_map.items()}).dropna()
    return {
        "disclaimer": "RESEARCH_SIMULATION_ONLY_NOT_APPROVED_POSITION_SIZING",
        "correlation_matrix": df.corr().round(4).to_dict(),
    }
