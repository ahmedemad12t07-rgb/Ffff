import { db } from '../../../server/db.ts';
import { DEFAULT_EMP005_REGIME_CONFIG } from '../../configuration/xauusdDefaultSpecs.ts';
import { appendEmp005AuditLog, ensureEmp005Database } from '../../database/repositories/sqliteEmp005Repo.ts';
import type { Emp005CandleBar } from '../../database/schemas/entities.ts';
import {
  computeAdxSeries,
  computeEmaSeries,
  computeRollingZScore,
  computeSmaSeries,
  computeWilderAtrSeries,
  computeWilderRsiSeries,
} from '../research/hypothesisAndStrategyEngine.ts';

export type Emp005RegimeLabel =
  | 'TRENDING_UP'
  | 'TRENDING_DOWN'
  | 'RANGING'
  | 'HIGH_VOLATILITY'
  | 'LOW_VOLATILITY'
  | 'EVENT_DISTORTED';

export interface Emp005RegimeConfig {
  version: string;
  adxTrendThreshold: number;
  atrRatioHighVolThreshold: number;
  atrRatioLowVolThreshold: number;
  rangeRatioShockThreshold: number;
  emaSlopeMinAtrNorm: number;
}

export interface CausalFeatureRow {
  index: number;
  knownAtTimeMs: number;
  knownAtTimeUtc: string;
  close: number;
  emaFast: number | null;
  emaSlow: number | null;
  smaSlow: number | null;
  atr14: number | null;
  rsi14: number | null;
  adx14: number | null;
  zScore20: number | null;
  h1TrendBias: number | null; // -1, 0, +1 or null if no completed H1 bar <= knownAtTimeMs
  h4TrendBias: number | null; // -1, 0, +1 or null
  regime: Emp005RegimeLabel;
}

const H1_MS = 60 * 60 * 1000;
const H4_MS = 4 * 60 * 60 * 1000;
const M15_MS = 15 * 60 * 1000;

/**
 * ENG-07: Strictly Causal Higher-Timeframe Bar Aggregation & Alignment
 * Higher-timeframe bars are ONLY visible once their CloseTime <= current M15 bar CloseTime.
 */
export function buildCompletedHigherTimeframeBias(
  m15Candles: Emp005CandleBar[],
  bucketMs: number,
  emaFastPeriod = 8,
  emaSlowPeriod = 20
): Array<{ closeTimeMs: number; bias: number }> {
  const buckets = new Map<number, Emp005CandleBar[]>();
  for (const bar of m15Candles) {
    const bucketStart = Math.floor(bar.tsMs / bucketMs) * bucketMs;
    const arr = buckets.get(bucketStart) ?? [];
    arr.push(bar);
    buckets.set(bucketStart, arr);
  }

  const htfBars: Array<{ closeTimeMs: number; close: number }> = [];
  const expectedSubBars = Math.round(bucketMs / M15_MS);
  const sortedStarts = Array.from(buckets.keys()).sort((a, b) => a - b);

  for (const start of sortedStarts) {
    const sub = buckets.get(start)!;
    // Only emit HTF bar if completed (last sub-bar reached bucket close boundary or full sub-bar count)
    const lastSubCloseMs = sub[sub.length - 1].tsMs + M15_MS;
    if (sub.length >= expectedSubBars || lastSubCloseMs >= start + bucketMs) {
      htfBars.push({
        closeTimeMs: start + bucketMs,
        close: sub[sub.length - 1].close,
      });
    }
  }

  const closes = htfBars.map((b) => b.close);
  const fast = computeEmaSeries(closes, emaFastPeriod);
  const slow = computeEmaSeries(closes, emaSlowPeriod);

  const result: Array<{ closeTimeMs: number; bias: number }> = [];
  for (let i = 0; i < htfBars.length; i++) {
    const f = fast[i];
    const s = slow[i];
    if (f !== null && s !== null) {
      result.push({
        closeTimeMs: htfBars[i].closeTimeMs,
        bias: f > s ? 1 : f < s ? -1 : 0,
      });
    }
  }
  return result;
}

export function getActiveRegimeConfig(): Emp005RegimeConfig {
  ensureEmp005Database();
  const row = db
    .prepare(`SELECT config_json FROM emp005_regime_configs ORDER BY updated_at DESC LIMIT 1`)
    .get() as { config_json: string } | undefined;
  return row ? (JSON.parse(row.config_json) as Emp005RegimeConfig) : DEFAULT_EMP005_REGIME_CONFIG;
}

export function updateRegimeConfig(
  cfg: Partial<Emp005RegimeConfig>,
  actorId: string,
  actorRole: string
): Emp005RegimeConfig {
  ensureEmp005Database();
  const current = getActiveRegimeConfig();
  const next: Emp005RegimeConfig = {
    version: cfg.version || `REGIME-CFG-${Date.now()}`,
    adxTrendThreshold: Number(cfg.adxTrendThreshold ?? current.adxTrendThreshold),
    atrRatioHighVolThreshold: Number(cfg.atrRatioHighVolThreshold ?? current.atrRatioHighVolThreshold),
    atrRatioLowVolThreshold: Number(cfg.atrRatioLowVolThreshold ?? current.atrRatioLowVolThreshold),
    rangeRatioShockThreshold: Number(cfg.rangeRatioShockThreshold ?? current.rangeRatioShockThreshold),
    emaSlopeMinAtrNorm: Number(cfg.emaSlopeMinAtrNorm ?? current.emaSlopeMinAtrNorm),
  };
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO emp005_regime_configs (config_version, config_json, updated_by, updated_at)
     VALUES (?, ?, ?, ?)`
  ).run(next.version, JSON.stringify(next), actorId, now);
  appendEmp005AuditLog(actorId, actorRole, 'UPDATE_REGIME_CONFIG', 'emp005_regime_configs', next.version, next as unknown as Record<string, unknown>);
  return next;
}

/**
 * ENG-06 + ENG-07 + ENG-08:
 * Computes strictly causal features + completed H1/H4 alignment + configurable regime state per bar.
 * Every feature at index i uses ONLY bars [0..i] with knownAtTimeMs = candles[i].tsMs + M15_MS.
 */
export function buildCausalFeatureMatrix(
  candles: Emp005CandleBar[],
  params: {
    fastPeriod: number;
    slowPeriod: number;
    atrPeriod: number;
    regimeConfig?: Emp005RegimeConfig;
  }
): CausalFeatureRow[] {
  const regimeCfg = params.regimeConfig ?? DEFAULT_EMP005_REGIME_CONFIG;
  const closes = candles.map((c) => c.close);
  const emaFast = computeEmaSeries(closes, params.fastPeriod);
  const emaSlow = computeEmaSeries(closes, params.slowPeriod);
  const smaSlow = computeSmaSeries(closes, params.slowPeriod);
  const atrSeries = computeWilderAtrSeries(candles, params.atrPeriod);
  const rsiSeries = computeWilderRsiSeries(closes, 14);
  const adxSeries = computeAdxSeries(candles, 14);
  const zScores = computeRollingZScore(closes, 20);

  // Rolling baseline ATR(40) for volatility regime ratio
  const validAtrNumbers = atrSeries.map((a) => a ?? 0);
  const atrBaseline = computeSmaSeries(validAtrNumbers, 40);

  const h1Biases = buildCompletedHigherTimeframeBias(candles, H1_MS);
  const h4Biases = buildCompletedHigherTimeframeBias(candles, H4_MS);

  let h1Ptr = 0;
  let h4Ptr = 0;

  const matrix: CausalFeatureRow[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const knownAtTimeMs = c.tsMs + M15_MS;

    // Advance HTF pointers strictly up to completed bars whose closeTimeMs <= knownAtTimeMs
    while (h1Ptr + 1 < h1Biases.length && h1Biases[h1Ptr + 1].closeTimeMs <= knownAtTimeMs) {
      h1Ptr++;
    }
    while (h4Ptr + 1 < h4Biases.length && h4Biases[h4Ptr + 1].closeTimeMs <= knownAtTimeMs) {
      h4Ptr++;
    }

    const h1TrendBias =
      h1Biases.length > 0 && h1Biases[h1Ptr].closeTimeMs <= knownAtTimeMs ? h1Biases[h1Ptr].bias : null;
    const h4TrendBias =
      h4Biases.length > 0 && h4Biases[h4Ptr].closeTimeMs <= knownAtTimeMs ? h4Biases[h4Ptr].bias : null;

    const atr = atrSeries[i];
    const adx = adxSeries[i];
    const ef = emaFast[i];
    const es = emaSlow[i];
    const baseAtr = atrBaseline[i];
    const barRange = c.high - c.low;

    let regime: Emp005RegimeLabel = 'RANGING';
    if (atr !== null && atr > 0) {
      if (barRange / atr >= regimeCfg.rangeRatioShockThreshold) {
        regime = 'EVENT_DISTORTED';
      } else if (baseAtr !== null && baseAtr > 0 && atr / baseAtr >= regimeCfg.atrRatioHighVolThreshold) {
        regime = 'HIGH_VOLATILITY';
      } else if (baseAtr !== null && baseAtr > 0 && atr / baseAtr <= regimeCfg.atrRatioLowVolThreshold) {
        regime = 'LOW_VOLATILITY';
      } else if (adx !== null && adx >= regimeCfg.adxTrendThreshold && ef !== null && es !== null) {
        regime = ef >= es ? 'TRENDING_UP' : 'TRENDING_DOWN';
      }
    }

    matrix.push({
      index: i,
      knownAtTimeMs,
      knownAtTimeUtc: new Date(knownAtTimeMs).toISOString(),
      close: c.close,
      emaFast: ef,
      emaSlow: es,
      smaSlow: smaSlow[i],
      atr14: atr,
      rsi14: rsiSeries[i],
      adx14: adx,
      zScore20: zScores[i],
      h1TrendBias,
      h4TrendBias,
      regime,
    });
  }

  return matrix;
}
