import crypto from 'crypto';
import { db } from '../../../server/db.ts';
import { loadEmp004Dataset } from '../datasets/dataValidationEngine.ts';
import { evaluateIndicatorDependencies } from '../dependency/dependencyEngine.ts';
import { evaluateMomentumSeries } from '../momentum/momentumEngine.ts';
import { evaluateEmp004Monitoring } from '../monitoring/monitoringEngine.ts';
import { evaluateQuantitativeRegimes } from '../regime/regimeEngine.ts';
import { evaluateSignalReliability } from '../reliability/reliabilityEngine.ts';
import { evaluateStatisticalFeatureSeries } from '../statistical/statisticalFeatureEngine.ts';
import { evaluateTrendStrengthSeries } from '../trend-strength/trendStrengthEngine.ts';
import { evaluateVolatilitySeries } from '../volatility/volatilityEngine.ts';
import type { Emp004OperationalState, Emp004ReportPayload, Emp004Timeframe } from '../types/contracts.ts';

function sanitizeCsvCell(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function exportEmp004ReportToCsv(report: Emp004ReportPayload): string {
  const rows: Array<[string, unknown]> = [
    ['report_id', report.report_id],
    ['report_type', report.report_type],
    ['employee_id', report.employee_id],
    ['task_id', report.task_id],
    ['utc_timestamp', report.utc_timestamp],
    ['instrument', report.instrument],
    ['source', report.source],
    ['dataset_version', report.dataset_version],
    ['timeframe', report.timeframe],
    ['closed_bar_status', report.closed_bar_status],
    ['quality', report.quality],
    ['uncertainty', report.uncertainty],
    ['operational_status', report.operational_status],
    ['report_hash', report.report_hash],
    ['formula_versions', JSON.stringify(report.formula_versions)],
    ['parameters', JSON.stringify(report.parameters)],
    ['measurements', JSON.stringify(report.measurements)],
    ['evidence', JSON.stringify(report.evidence)],
    ['limitations', report.limitations.join(' | ')],
  ];
  return [
    'field,value',
    ...rows.map(([k, v]) => `${sanitizeCsvCell(k)},${sanitizeCsvCell(v)}`),
  ].join('\n');
}

export function generateEmp004Report(
  params: {
    datasetId: string;
    reportType: Emp004ReportPayload['report_type'];
    taskId?: string;
  },
  actorId: string
): Emp004ReportPayload {
  const loaded = loadEmp004Dataset(params.datasetId);
  if (!loaded.dataset) {
    throw new Error(`مجموعة البيانات ${params.datasetId} غير موجودة.`);
  }

  const settingsRow = db
    .prepare(`SELECT settings_json FROM emp004_system_settings WHERE config_id = 'EMP004-CFG-3.0.0'`)
    .get() as { settings_json: string } | undefined;
  const cfg = settingsRow ? (JSON.parse(settingsRow.settings_json) as Record<string, number | string>) : {};

  const candles = loaded.closedCandles;
  const blocked = loaded.dataset.validation_status === 'BLOCKED' || candles.length === 0;
  const monitoring = evaluateEmp004Monitoring(params.datasetId);

  let measurements: Record<string, unknown> = {};
  if (!blocked) {
    const mom = evaluateMomentumSeries(candles);
    const vol = evaluateVolatilitySeries(candles);
    const trend = evaluateTrendStrengthSeries(candles);
    const stats = evaluateStatisticalFeatureSeries(candles);
    const reg = evaluateQuantitativeRegimes(candles);
    const rel = evaluateSignalReliability(candles);
    const dep = evaluateIndicatorDependencies(candles);

    measurements = {
      latestCandleTimestamp: candles[candles.length - 1].timestamp,
      latestClose: candles[candles.length - 1].close,
      momentum: mom[mom.length - 1],
      volatility: vol[vol.length - 1],
      trendStrength: trend[trend.length - 1],
      statistical: stats[stats.length - 1],
      regime: reg[reg.length - 1],
      reliabilitySummary: rel,
      dependencyPairsCount: dep.pairs.length,
      monitoringSnapshot: monitoring,
    };
  } else {
    measurements = {
      blockedReason: 'Data validation failed or zero closed candles available',
      validationReport: JSON.parse(String(loaded.dataset.report_json || '{}')),
    };
  }

  const operational_status: Emp004OperationalState = blocked ? 'BLOCKED' : monitoring.operational_state;
  const report_id = `REP4-${params.reportType}-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();

  const basePayload: Omit<Emp004ReportPayload, 'report_hash'> = {
    report_id,
    report_type: params.reportType,
    employee_id: 'EMP-004',
    task_id: params.taskId || `TASK-EMP004-${Date.now()}`,
    utc_timestamp: now,
    instrument: 'XAUUSD',
    source: `${loaded.dataset.source_id} (${loaded.dataset.storage_mode})`,
    dataset_version: String(loaded.dataset.dataset_version),
    timeframe: loaded.dataset.timeframe as Emp004Timeframe,
    closed_bar_status: `CLOSED=${loaded.dataset.closed_candles} | INCOMPLETE_EXCLUDED=${loaded.dataset.incomplete_candles}`,
    formula_versions: {
      SMA: '1.0.0',
      EMA: '1.0.0',
      WMA: '1.0.0',
      HMA: '1.0.0',
      RSI: '1.0.0',
      MACD: '1.0.0',
      ADX: '1.0.0',
      ATR: '1.0.0',
      BOLLINGER: '1.0.0',
      HISTORICAL_VOL: '1.0.0',
    },
    parameters: cfg,
    measurements,
    quality: operational_status,
    uncertainty: blocked
      ? 'البيانات غير صالحة أو محجوبة؛ تم إيقاف القياس لحماية سلامة المخرجات.'
      : 'قياسات كمية تاريخية/وصفية فقط؛ لا تمثل تنبؤاً أو إشارة تنفيذ تداول.',
    evidence: {
      datasetFingerprintSha256: loaded.dataset.fingerprint_sha256,
      monitoringId: monitoring.snapshot_id,
      readOnlyMandate: 'ZERO_EXECUTION_READ_ONLY',
      newsContext: 'NEWS CONTEXT UNAVAILABLE',
    },
    limitations: [
      'EMP-004 لا يملك صلاحية تنفيذ تداول أو إصدار قرارات تداول مستقلة.',
      'Cloud Storage غير مهيأ — التخزين الفعلي يعتمد على SQLite + Firestore Metadata عند تسجيل الدخول.',
      'المصادر الخارجية الحية (Deriv/TwelveData عبر INSTITUTIONAL_API_KEY) غير متصلة ما لم تُضبط مفاتيحها.',
    ],
    operational_status,
  };

  const report_hash = crypto.createHash('sha256').update(JSON.stringify(basePayload)).digest('hex');
  const report: Emp004ReportPayload = { ...basePayload, report_hash };

  db.prepare(
    `INSERT INTO emp004_reports (
      report_id, report_type, task_id, dataset_version, timeframe,
      operational_status, report_hash, payload_json, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    report.report_id,
    report.report_type,
    report.task_id,
    report.dataset_version,
    report.timeframe,
    report.operational_status,
    report.report_hash,
    JSON.stringify(report),
    actorId,
    now
  );

  return report;
}
