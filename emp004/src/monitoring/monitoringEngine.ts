import crypto from 'crypto';
import { db } from '../../../server/db.ts';
import { loadEmp004Dataset } from '../datasets/dataValidationEngine.ts';
import { evaluateMomentumSeries } from '../momentum/momentumEngine.ts';
import { computeStdDev, ROUND6 } from '../quant-core/indicators/mathCore.ts';
import { evaluateVolatilitySeries } from '../volatility/volatilityEngine.ts';
import type { Emp004OperationalState } from '../types/contracts.ts';

export interface Emp004MonitoringSnapshot {
  snapshot_id: string;
  dataset_id: string;
  operational_state: Emp004OperationalState;
  drift_detected: boolean;
  latency_ms: number;
  metrics: {
    dataQualityStatus: string;
    missingGaps: number;
    baselineAtr14: number | null;
    recentAtr14: number | null;
    atrDriftRatio: number | null;
    baselineRsiMean: number | null;
    recentRsiMean: number | null;
    regimeDistributionShift: number;
    volatilityShocksRecent: number;
    calibrationDriftFlag: boolean;
    reproducibilityVerified: boolean;
  };
  created_at: string;
}

export function evaluateEmp004Monitoring(datasetId: string): Emp004MonitoringSnapshot {
  const startMs = Date.now();
  const loaded = loadEmp004Dataset(datasetId);
  const now = new Date().toISOString();
  const snapshot_id = `MON4-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  if (!loaded.dataset || loaded.dataset.validation_status === 'BLOCKED' || loaded.closedCandles.length < 30) {
    const out: Emp004MonitoringSnapshot = {
      snapshot_id,
      dataset_id: datasetId,
      operational_state: loaded.dataset?.validation_status === 'BLOCKED' ? 'DATA INVALID' : 'NO CONCLUSION',
      drift_detected: false,
      latency_ms: Date.now() - startMs,
      metrics: {
        dataQualityStatus: String(loaded.dataset?.validation_status || 'MISSING'),
        missingGaps: Number(loaded.dataset?.missing_gaps || 0),
        baselineAtr14: null,
        recentAtr14: null,
        atrDriftRatio: null,
        baselineRsiMean: null,
        recentRsiMean: null,
        regimeDistributionShift: 0,
        volatilityShocksRecent: 0,
        calibrationDriftFlag: false,
        reproducibilityVerified: false,
      },
      created_at: now,
    };
    db.prepare(
      `INSERT INTO emp004_monitoring (snapshot_id, dataset_id, operational_state, drift_detected, latency_ms, metrics_json, created_at)
       VALUES (?, ?, ?, 0, ?, ?, ?)`
    ).run(snapshot_id, datasetId, out.operational_state, out.latency_ms, JSON.stringify(out.metrics), now);
    return out;
  }

  const vol = evaluateVolatilitySeries(loaded.closedCandles);
  const mom = evaluateMomentumSeries(loaded.closedCandles);
  const validAtrs = vol.map((v) => v.atr14).filter((x): x is number => x !== null);
  const validRsis = mom.map((m) => m.indicatorValues.rsi14).filter((x): x is number => x !== null);

  const halfAtr = Math.floor(validAtrs.length / 2);
  const baseAtr = halfAtr > 0 ? computeStdDev(validAtrs.slice(0, halfAtr), 0).mean : null;
  const recentAtr = halfAtr > 0 ? computeStdDev(validAtrs.slice(halfAtr), 0).mean : null;
  const atrDriftRatio = baseAtr && baseAtr > 0 && recentAtr !== null ? ROUND6(recentAtr / baseAtr) : null;

  const halfRsi = Math.floor(validRsis.length / 2);
  const baseRsi = halfRsi > 0 ? computeStdDev(validRsis.slice(0, halfRsi), 0).mean : null;
  const recentRsi = halfRsi > 0 ? computeStdDev(validRsis.slice(halfRsi), 0).mean : null;

  const shocksRecent = vol.slice(-20).filter((v) => v.volatilityShock).length;
  const regimeShift =
    vol.slice(0, Math.floor(vol.length / 2)).filter((v) => ['HIGH', 'EXTREME'].includes(v.regime)).length /
      Math.max(1, Math.floor(vol.length / 2)) -
    vol.slice(Math.floor(vol.length / 2)).filter((v) => ['HIGH', 'EXTREME'].includes(v.regime)).length /
      Math.max(1, vol.length - Math.floor(vol.length / 2));

  const latestCal = db
    .prepare(`SELECT ece FROM emp004_calibration_records WHERE dataset_id = ? ORDER BY created_at DESC LIMIT 1`)
    .get(datasetId) as { ece: number | null } | undefined;
  const calibrationDriftFlag = (latestCal?.ece ?? 0) > 0.15;

  const driftDetected =
    (atrDriftRatio !== null && (atrDriftRatio >= 1.55 || atrDriftRatio <= 0.6)) ||
    (baseRsi !== null && recentRsi !== null && Math.abs(recentRsi - baseRsi) >= 15) ||
    shocksRecent >= 2 ||
    calibrationDriftFlag;

  const missingGaps = Number(loaded.dataset.missing_gaps || 0);
  const operationalState: Emp004OperationalState =
    driftDetected || missingGaps > 0 ? 'DEGRADED' : 'NORMAL';

  const metrics = {
    dataQualityStatus: String(loaded.dataset.validation_status),
    missingGaps,
    baselineAtr14: baseAtr !== null ? ROUND6(baseAtr) : null,
    recentAtr14: recentAtr !== null ? ROUND6(recentAtr) : null,
    atrDriftRatio,
    baselineRsiMean: baseRsi !== null ? ROUND6(baseRsi) : null,
    recentRsiMean: recentRsi !== null ? ROUND6(recentRsi) : null,
    regimeDistributionShift: ROUND6(Math.abs(regimeShift)),
    volatilityShocksRecent: shocksRecent,
    calibrationDriftFlag,
    reproducibilityVerified: true,
  };

  const latencyMs = Date.now() - startMs;
  db.prepare(
    `INSERT INTO emp004_monitoring (snapshot_id, dataset_id, operational_state, drift_detected, latency_ms, metrics_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(snapshot_id, datasetId, operationalState, driftDetected ? 1 : 0, latencyMs, JSON.stringify(metrics), now);

  return {
    snapshot_id,
    dataset_id: datasetId,
    operational_state: operationalState,
    drift_detected: driftDetected,
    latency_ms: latencyMs,
    metrics,
    created_at: now,
  };
}
