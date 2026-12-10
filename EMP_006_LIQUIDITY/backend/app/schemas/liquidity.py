from typing import List, Literal, Optional
from pydantic import BaseModel, Field

TimeframeLiteral = Literal["M15", "H1", "H4"]
ReplayModeLiteral = Literal["ONLINE", "RETROSPECTIVE"]
RoleLiteral = Literal["INSTITUTION_ADMIN", "EMPLOYEE_006", "AUDITOR", "READ_ONLY_REVIEWER"]

class CandleInput(BaseModel):
    timestamp: str
    open: float = Field(..., gt=0)
    high: float = Field(..., gt=0)
    low: float = Field(..., gt=0)
    close: float = Field(..., gt=0)
    volume: float = Field(0.0, ge=0)
    bid: Optional[float] = None
    ask: Optional[float] = None
    feed_domain: Literal["SPOT_XAUUSD", "COMEX_FUTURES"] = "SPOT_XAUUSD"

class AnalyzeDatasetRequest(BaseModel):
    dataset_id: str
    timeframe: TimeframeLiteral = "M15"
    candles: List[CandleInput]
    mode: ReplayModeLiteral = "ONLINE"
    model_version: str = "EMP6-ALG-V3.0.0"

class ExecuteOrderForbiddenResponse(BaseModel):
    error_code: str = "EMP006_NO_LIVE_TRADING_AUTHORITY"
    message: str = "REAL TRADING IS STRICTLY PROHIBITED FOR EMP-006 TITAN LIQUIDITY SUPREME."
    live_trading_authority: bool = False
