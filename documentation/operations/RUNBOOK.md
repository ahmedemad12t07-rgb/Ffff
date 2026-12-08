# EMP-004 TITAN SUPREME — Operations Runbook

## 1. Normal Daily Research & Measurement Workflow
1. Verify data sources under **مصادر البيانات (Data Sources)**; external feeds show `NOT_CONNECTED` unless corresponding secrets (`DERIV_API_TOKEN`, `INSTITUTIONAL_API_KEY`, `INSTITUTIONAL_FEED_URL`) are present.
2. Upload verified XAUUSD historical CSV (`timestamp,open,high,low,close,volume`) or generate explicitly tagged `SQLITE_RESEARCH_FIXTURES` data in **استيراد والتحقق من البيانات**.
3. Inspect computations across **مختبر المؤشرات**, **الزخم**, **التذبذب**, **قوة الاتجاه**, **الأطر المتعددة (M15/H1/H4)**, **الاعتمادية**, and **الأنظمة الكمية**.
4. Run pre-registered hypotheses in **تجارب البحث الكمي** and verify OOS calibration in **معايرة الاحتمالات** (note: `N < 30` or missing ground truth enforces `INSUFFICIENT DATA – NO CALIBRATED PROBABILITY`).
5. Trigger independent verification via `MGR-004` (`AUDITOR`) under **التدقيق وضبط التغييرات**: run `TEST-001..TEST-055`, evaluate `GATE-001..GATE-020`, and review change requests.

## 2. Degraded / Incident Response
- If **مراقبة البيانات والنماذج** reports `DATA INVALID` or `BLOCKED`: halt downstream indicator export immediately; inspect validation issues under Screen 3.
- Use **إعدادات النظام** (`pipelinePaused = true`) by `MGR_001` / `AUDITOR` / `CEO` to freeze new runs cleanly during anomaly investigation.
- Never alter `emp004_datasets`, `emp004_reports`, `emp004_research_experiments`, or `emp004_audit_logs` directly — SQLite triggers enforce strict append-only immutability.
