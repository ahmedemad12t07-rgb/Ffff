import os
from dataclasses import dataclass

@dataclass(frozen=True)
class Emp006Settings:
    employee_id: str = "EMP-006"
    official_name: str = "TITAN LIQUIDITY SUPREME"
    instrument: str = "XAUUSD"
    model_version: str = "EMP6-ALG-V3.0.0"
    offline_build_mode: bool = os.getenv("OFFLINE_BUILD_MODE", "true").lower() == "true"
    worker_token: str = os.getenv("EMP006_PYTHON_WORKER_TOKEN", "")
    tick_size: float = 0.01
    atr_period: int = 14
    alpha_atr: float = 0.15
    epsilon_cap: float = 1.25
    real_trading_prohibited: bool = True

settings = Emp006Settings()
