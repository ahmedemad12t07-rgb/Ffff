import hmac
from fastapi import Header, HTTPException
from ..core.config import settings

def verify_worker_token(authorization: str = Header(default="")) -> str:
    if not settings.worker_token:
        return "LOCAL_UNBOUND_DEV_MODE"
    expected = f"Bearer {settings.worker_token}"
    if not hmac.compare_digest(authorization, expected):
        raise HTTPException(status_code=401, detail="Invalid EMP-006 worker bearer token.")
    return "AUTHORIZED"
