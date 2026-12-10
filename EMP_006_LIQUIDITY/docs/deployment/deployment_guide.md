# EMP-006 Deployment & Cloud Run Operations

1. **Docker Build**: `docker build -f EMP_006_LIQUIDITY/deployment/Dockerfile -t gcr.io/gen-lang-client-0145742209/emp006-titan-liquidity:3.0.0 EMP_006_LIQUIDITY`
2. **Cloud Run Deploy**: `gcloud run services replace EMP_006_LIQUIDITY/deployment/cloudrun/service.yaml --region us-central1`
3. **Bind URL in Main Platform**: Set `EMP006_PYTHON_WORKER_URL` and `EMP006_PYTHON_WORKER_TOKEN`, then toggle `OFFLINE_BUILD_MODE = false` when ready to enable external Cloud Run / Twelve Data / Gemini traffic.
4. **GCS Storage Activation**: Deploy `EMP_006_LIQUIDITY/deployment/firebase/storage.rules` and configure ADC / GCS bucket credentials to upgrade `TEMP_LOCAL_GCS_NOT_BOUND` to `CLOUD_STORAGE`.
