import { db } from '../db.ts';
import {
  classifyStructureAndDetectEvents,
  detectCausalDcVolatilitySwings,
  getActiveSwingConfig,
} from '../emp001/swingAndStructureModule.ts';
import type { CanonicalCandle } from '../emp001/types.ts';
import { computeCandleMeasurements } from '../emp002/candleGeometryModule.ts';
import { evaluatePriceActionBehaviors } from '../emp002/priceActionAndBreakoutModule.ts';
import { evaluateSequenceStateHistory } from '../emp002/sequenceStateModule.ts';
import type { Candle as Emp002Candle } from '../emp002/types.ts';
import {
  computeWilderAtr14Series,
  getEmp003ActiveConfig,
} from '../emp003/dataValidationAndAtrModule.ts';
import { discoverAndClusterEmp003Zones } from '../emp003/discoveryAndGeometryModule.ts';
import type { Emp003Candle } from '../emp003/types.ts';
import { evaluateQuantitativeRegimes } from '../../emp004/src/regime/regimeEngine.ts';
import type { Emp004Candle } from '../../emp004/src/types/contracts.ts';
import {
  buildCausalFeatureMatrix,
  getActiveRegimeConfig,
} from '../../EMP_005_QUANT/backend/features/featureAndRegimeEngine.ts';
import type { Emp005CandleBar } from '../../EMP_005_QUANT/database/schemas/entities.ts';

export type Group1MindStatus = 'ACTIVE' | 'IDLE' | 'DEGRADED' | 'ERROR';

export type Group1SpecialistId = 'EMP-001' | 'EMP-002' | 'EMP-003' | 'EMP-004' | 'EMP-005';

export interface Group1MindOutcome {
  mindId: Group1SpecialistId | 'CEO-001' | 'MGR-001' | 'MGR-002' | 'MGR-003' | 'MGR-004';
  status: Group1MindStatus;
  summaryText: string;
  engineRan: string;
  metrics: Record<string, string | number | boolean | null>;
  error?: string;
}

export interface Group1SpecialistTelemetryResult {
  barsAnalyzed: number;
  latestBarTs: number | null;
  latestBarSource: string | null;
  durationMs: number;
  zeroLiveExecution: true;
  outcomes: Record<Group1SpecialistId, Group1MindOutcome>;
  activeCount: number;
  idleCount: number;
  degradedCount: number;
  errorCount: number;
}

interface RawMarketDataRow {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  spread: number | null;
  data_source: string;
}

const M15_MS = 15 * 60 * 1000;
const MIN_BARS_FOR_SPECIALISTS = 20;

export function loadContiguousNonDemoM15Bars(limit = 200): RawMarketDataRow[] {
  const safeLimit = Math.max(10, Math.min(500, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT ts, open, high, low, close, volume, spread, data_source
       FROM market_data
       WHERE symbol = 'XAUUSD'
         AND timeframe = 'M15'
         AND is_demo = 0
         AND data_source NOT IN ('DEMO SYNTHETIC DATASET', 'M2_UNIT_TEST_FIXTURE', 'UNIT_TEST_FIXTURE')
       ORDER BY ts DESC
       LIMIT ?`
    )
    .all(safeLimit) as RawMarketDataRow[];

  // Reverse to ascending order and deduplicate/sanitize OHLC strictly
  const seen = new Set<number>();
  const ordered: RawMarketDataRow[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (!Number.isFinite(r.ts) || r.ts <= 0 || seen.has(r.ts)) continue;
    if (
      !Number.isFinite(r.open) ||
      !Number.isFinite(r.high) ||
      !Number.isFinite(r.low) ||
      !Number.isFinite(r.close) ||
      r.open <= 0 ||
      r.high <= 0 ||
      r.low <= 0 ||
      r.close <= 0 ||
      r.high < Math.max(r.open, r.close) ||
      r.low > Math.min(r.open, r.close)
    ) {
      continue;
    }
    seen.add(r.ts);
    ordered.push(r);
  }
  return ordered;
}

function buildInsufficientOutcome(
  mindId: Group1SpecialistId,
  engineRan: string,
  barCount: number
): Group1MindOutcome {
  return {
    mindId,
    status: 'IDLE',
    engineRan,
    summaryText: `بيانات غير كافية (${barCount}/${MIN_BARS_FOR_SPECIALISTS} شمعة M15) — في وضع انتظار (IDLE)`,
    metrics: { barsAnalyzed: barCount, minBarsRequired: MIN_BARS_FOR_SPECIALISTS },
  };
}

function buildErrorOutcome(
  mindId: Group1SpecialistId,
  engineRan: string,
  err: unknown
): Group1MindOutcome {
  const msg = err instanceof Error ? err.message : String(err);
  return {
    mindId,
    status: 'ERROR',
    engineRan,
    summaryText: `تعذر تشغيل المحرك (${engineRan}): ${msg}`,
    metrics: {},
    error: msg,
  };
}

/**
 * Runs the real, pure, causal, non-executing deterministic engines for EMP-001..EMP-005
 * on the latest non-demo M15 XAUUSD bars stored in market_data.
 * - Never writes fake statuses.
 * - Returns IDLE if bars < 20, DEGRADED if an engine cannot complete (e.g. ATR blocked), ERROR on throw.
 * - EMP-005 is strictly READ_ONLY_RESEARCH (zeroLiveExecution: true).
 */
export function runGroup1SpecialistTelemetry(params: {
  nowMs?: number;
  marketPrice?: number;
  spreadUsd?: number;
  barsOverride?: RawMarketDataRow[];
}): Group1SpecialistTelemetryResult {
  const startMs = Date.now();
  const nowMs = params.nowMs ?? startMs;
  const bars = params.barsOverride ? [...params.barsOverride] : loadContiguousNonDemoM15Bars(200);
  const latestBar = bars.length > 0 ? bars[bars.length - 1] : null;
  const latestPrice = Number.isFinite(params.marketPrice) ? Number(params.marketPrice) : latestBar?.close ?? 0;

  const outcomes: Record<Group1SpecialistId, Group1MindOutcome> = {
    'EMP-001': buildInsufficientOutcome('EMP-001', 'detectCausalDcVolatilitySwings', bars.length),
    'EMP-002': buildInsufficientOutcome('EMP-002', 'evaluateSequenceStateHistory', bars.length),
    'EMP-003': buildInsufficientOutcome('EMP-003', 'discoverAndClusterEmp003Zones', bars.length),
    'EMP-004': buildInsufficientOutcome('EMP-004', 'evaluateQuantitativeRegimes', bars.length),
    'EMP-005': buildInsufficientOutcome('EMP-005', 'buildCausalFeatureMatrix', bars.length),
  };

  if (bars.length >= MIN_BARS_FOR_SPECIALISTS) {
    const evalMs = Math.max(nowMs, (latestBar?.ts ?? 0) + M15_MS);

    // ── EMP-001: Market Structure (Swings + BOS/CHOCH/MSS) ──
    try {
      const cfg1 = getActiveSwingConfig();
      const e1Candles: CanonicalCandle[] = bars.map((b, i) => {
        const closeIso = new Date(b.ts + M15_MS).toISOString();
        return {
          candle_id: `G1-E1-M15-${i}-${b.ts}`,
          dataset_id: 'LIVE-SQLITE-M15',
          instrument: 'XAUUSD',
          timeframe: 'M15',
          ts: b.ts,
          candle_close_time: closeIso,
          availability_time: closeIso,
          arrival_time: closeIso,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
          tick_volume: b.volume,
          real_volume: null,
          provider: b.data_source || 'SQLITE_M15',
          timezone: 'UTC',
          precision_digits: 2,
          tick_size: 0.01,
          completeness_status: 'COMPLETE',
        };
      });
      const swingOut = detectCausalDcVolatilitySwings(e1Candles, 'G1-LIVE-RUN', cfg1, evalMs);
      const clsOut = classifyStructureAndDetectEvents({
        candles: e1Candles,
        swings: swingOut.swings,
        atrSeries: swingOut.atrSeries,
        runId: 'G1-LIVE-RUN',
        timeframe: 'M15',
      });
      const confirmedSwings = swingOut.swings.filter((s) => s.state === 'CONFIRMED').length;
      const latestAtr = [...swingOut.atrSeries].reverse().find((v) => v !== null) ?? null;
      const lastEvent = clsOut.events[clsOut.events.length - 1];
      outcomes['EMP-001'] = {
        mindId: 'EMP-001',
        status: 'ACTIVE',
        engineRan: 'detectCausalDcVolatilitySwings+classifyStructureAndDetectEvents',
        summaryText: `بنية M15: ${clsOut.structureClassification} (${clsOut.dominantDirection}) · قمم/قيعان مؤكدة=${confirmedSwings} · أحداث=${clsOut.events.length}${lastEvent ? ` (${lastEvent.event_type})` : ''} @ $${latestPrice.toFixed(2)}`,
        metrics: {
          barsAnalyzed: bars.length,
          confirmedSwings,
          eventsCount: clsOut.events.length,
          structure: clsOut.structureClassification,
          dominantDirection: clsOut.dominantDirection,
          atr14: latestAtr,
        },
      };
    } catch (err) {
      outcomes['EMP-001'] = buildErrorOutcome('EMP-001', 'detectCausalDcVolatilitySwings', err);
    }

    // ── EMP-002: Candle Geometry, Sequence State & Price Action ──
    try {
      const e2Candles: Emp002Candle[] = bars.map((b, i) => {
        const openIso = new Date(b.ts).toISOString();
        const closeIso = new Date(b.ts + M15_MS).toISOString();
        return {
          candle_id: `G1-E2-M15-${i}-${b.ts}`,
          series_id: 'LIVE-SQLITE-M15',
          instrument: 'XAUUSD',
          timeframe: 'M15',
          ts_ms: b.ts,
          open_time: openIso,
          close_time: closeIso,
          arrival_time: closeIso,
          availability_time: closeIso,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
          tick_volume: b.volume,
          real_volume: null,
          completeness_status: 'COMPLETE',
          quality_state: 'VALID',
          quality_flags: [],
          provider: b.data_source || 'SQLITE_M15',
          timezone: 'UTC',
          precision_digits: 2,
          tick_size: 0.01,
          version: 'G1-LIVE-1.0',
        };
      });
      const measurements = computeCandleMeasurements(e2Candles);
      const seqHistory = evaluateSequenceStateHistory('LIVE-SQLITE-M15', 'M15', e2Candles, measurements);
      const behaviors = evaluatePriceActionBehaviors(e2Candles, measurements, seqHistory, []);
      const latestSeq = seqHistory[seqHistory.length - 1];
      const latestMeas = measurements[measurements.length - 1];
      const observedBehaviors = behaviors.filter((b) => b.status === 'OBSERVED').map((b) => b.behavior_type);
      outcomes['EMP-002'] = {
        mindId: 'EMP-002',
        status: 'ACTIVE',
        engineRan: 'computeCandleMeasurements+evaluateSequenceStateHistory+evaluatePriceActionBehaviors',
        summaryText: `تسلسل الشموع M15: ${latestSeq?.state ?? 'UNKNOWN'} · سلوك مرصود=${observedBehaviors.length > 0 ? observedBehaviors.slice(0, 3).join(',') : 'NONE'} · ATR14=${latestMeas?.atr_14 ?? 'N/A'}`,
        metrics: {
          barsAnalyzed: bars.length,
          sequenceState: latestSeq?.state ?? 'UNKNOWN',
          observedBehaviorsCount: observedBehaviors.length,
          bodyRatio: latestMeas?.body_ratio ?? null,
          atr14: latestMeas?.atr_14 ?? null,
        },
      };
    } catch (err) {
      outcomes['EMP-002'] = buildErrorOutcome('EMP-002', 'evaluateSequenceStateHistory', err);
    }

    // ── EMP-003: Support, Resistance & Supply-Demand Zones ──
    try {
      const cfg3 = getEmp003ActiveConfig();
      const rawE3: Emp003Candle[] = bars.map((b, i) => {
        const openIso = new Date(b.ts).toISOString();
        const closeIso = new Date(b.ts + M15_MS).toISOString();
        return {
          candle_id: `G1-E3-M15-${i}-${b.ts}`,
          dataset_id: 'LIVE-SQLITE-M15',
          dataset_version: 'v1.0.0',
          symbol: 'XAUUSD',
          timeframe: 'M15',
          ts_ms: b.ts,
          timestamp_utc: openIso,
          candle_close_time: closeIso,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
          volume: b.volume,
          volume_type: b.volume === null ? 'NONE' : 'TICK_VOLUME_NOT_EXCHANGE_VOLUME',
          source_id: b.data_source || 'SQLITE_M15',
          tick_size: 0.01,
          price_precision: 2,
          data_status: 'FINAL',
          quality_flags: [],
          tr: null,
          atr_14: null,
        };
      });
      const atrOut = computeWilderAtr14Series(rawE3);
      if (atrOut.atrBlocked) {
        outcomes['EMP-003'] = {
          mindId: 'EMP-003',
          status: 'DEGRADED',
          engineRan: 'computeWilderAtr14Series+discoverAndClusterEmp003Zones',
          summaryText: `ATR(14) غير متاح (شموع=${bars.length}) — اكتشاف المناطق محجوب مؤقتاً`,
          metrics: { barsAnalyzed: bars.length, atrBlocked: true, zonesCount: 0, pivotsCount: 0 },
        };
      } else {
        const zOut = discoverAndClusterEmp003Zones(atrOut.candles, cfg3, { analysisTimeMs: evalMs });
        if (zOut.atrBlocked) {
          outcomes['EMP-003'] = {
            mindId: 'EMP-003',
            status: 'DEGRADED',
            engineRan: 'discoverAndClusterEmp003Zones',
            summaryText: 'اكتشاف مناطق العرض والطلب محجوب لعدم توفر ATR صالح',
            metrics: { barsAnalyzed: bars.length, atrBlocked: true, zonesCount: 0 },
          };
        } else {
          const activeSup = zOut.zones.filter((z) => z.type === 'SUPPORT' || z.type === 'DEMAND_DBR' || z.type === 'DEMAND_RBR').length;
          const activeRes = zOut.zones.filter((z) => z.type === 'RESISTANCE' || z.type === 'SUPPLY_RBD' || z.type === 'SUPPLY_DBD').length;
          const nearest = [...zOut.zones]
            .filter((z) => z.normalized_distance_latest !== null)
            .sort((a, b) => Math.abs(a.normalized_distance_latest ?? 999) - Math.abs(b.normalized_distance_latest ?? 999))[0];
          outcomes['EMP-003'] = {
            mindId: 'EMP-003',
            status: 'ACTIVE',
            engineRan: 'computeWilderAtr14Series+discoverAndClusterEmp003Zones',
            summaryText: `مناطق M15 المكتشفة: ${zOut.zones.length} (دعم/طلب=${activeSup}، مقاومة/عرض=${activeRes}) · ارتكازات=${zOut.pivots.length}${nearest ? ` · أقرب=${nearest.type} [${nearest.lower_boundary.toFixed(2)}-${nearest.upper_boundary.toFixed(2)}]` : ''}`,
            metrics: {
              barsAnalyzed: bars.length,
              pivotsCount: zOut.pivots.length,
              zonesCount: zOut.zones.length,
              supportDemandCount: activeSup,
              resistanceSupplyCount: activeRes,
              atrBlocked: false,
            },
          };
        }
      }
    } catch (err) {
      outcomes['EMP-003'] = buildErrorOutcome('EMP-003', 'discoverAndClusterEmp003Zones', err);
    }

    // ── EMP-004: Quantitative Indicators & Regime Classification ──
    try {
      const e4Candles: Emp004Candle[] = bars.map((b) => ({
        instrument: 'XAUUSD',
        timeframe: 'M15',
        timestamp: new Date(b.ts + M15_MS).toISOString(),
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
        volumeType: b.volume === null ? 'UNKNOWN' : 'TICK',
        sourceId: b.data_source || 'SQLITE_M15',
        datasetVersion: 'LIVE-SQLITE-M15-v1',
        isClosed: true,
      }));
      const regimes = evaluateQuantitativeRegimes(e4Candles);
      const last = regimes[regimes.length - 1];
      outcomes['EMP-004'] = {
        mindId: 'EMP-004',
        status: last ? 'ACTIVE' : 'DEGRADED',
        engineRan: 'evaluateQuantitativeRegimes',
        summaryText: last
          ? `نظام المؤشرات M15: تذبذب=${last.volatility} · زخم=${last.momentum} · اتجاه=${last.directionalStrength} · ضوضاء=${last.noiseLevel} · انتقال=${last.transitionState}`
          : 'لم ينتج محرك الأنظمة الكمية لقطة حديثة',
        metrics: {
          barsAnalyzed: bars.length,
          volatility: last?.volatility ?? 'UNKNOWN',
          momentum: last?.momentum ?? 'UNKNOWN',
          directionalStrength: last?.directionalStrength ?? 'UNKNOWN',
          noiseLevel: last?.noiseLevel ?? 'UNKNOWN',
          transitionState: last?.transitionState ?? 'UNKNOWN',
        },
      };
    } catch (err) {
      outcomes['EMP-004'] = buildErrorOutcome('EMP-004', 'evaluateQuantitativeRegimes', err);
    }

    // ── EMP-005: Quantitative Research Feature Matrix (ZERO LIVE TRADING AUTHORITY) ──
    try {
      const cfg5 = getActiveRegimeConfig();
      const e5Candles: Emp005CandleBar[] = bars.map((b) => ({
        tsMs: b.ts,
        timestampUtc: new Date(b.ts).toISOString(),
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume ?? 0,
        spread: b.spread ?? params.spreadUsd ?? undefined,
      }));
      const matrix = buildCausalFeatureMatrix(e5Candles, {
        fastPeriod: 8,
        slowPeriod: 20,
        atrPeriod: 14,
        regimeConfig: cfg5,
      });
      const lastRow = matrix[matrix.length - 1];
      outcomes['EMP-005'] = {
        mindId: 'EMP-005',
        status: lastRow ? 'ACTIVE' : 'DEGRADED',
        engineRan: 'buildCausalFeatureMatrix(RESEARCH_ONLY)',
        summaryText: lastRow
          ? `بحثي فقط (بلا تداول حي) · نظام=${lastRow.regime} · RSI14=${lastRow.rsi14 !== null ? lastRow.rsi14.toFixed(1) : 'N/A'} · ADX14=${lastRow.adx14 !== null ? lastRow.adx14.toFixed(1) : 'N/A'} · H1=${lastRow.h1TrendBias ?? 'N/A'}`
          : 'مصفوفة الميزات الكمية فارغة',
        metrics: {
          barsAnalyzed: bars.length,
          regime: lastRow?.regime ?? 'UNKNOWN',
          rsi14: lastRow?.rsi14 ?? null,
          adx14: lastRow?.adx14 ?? null,
          atr14: lastRow?.atr14 ?? null,
          h1TrendBias: lastRow?.h1TrendBias ?? null,
          h4TrendBias: lastRow?.h4TrendBias ?? null,
          zeroLiveExecution: true,
        },
      };
    } catch (err) {
      outcomes['EMP-005'] = buildErrorOutcome('EMP-005', 'buildCausalFeatureMatrix', err);
    }
  }

  const list = Object.values(outcomes);
  return {
    barsAnalyzed: bars.length,
    latestBarTs: latestBar?.ts ?? null,
    latestBarSource: latestBar?.data_source ?? null,
    durationMs: Date.now() - startMs,
    zeroLiveExecution: true,
    outcomes,
    activeCount: list.filter((o) => o.status === 'ACTIVE').length,
    idleCount: list.filter((o) => o.status === 'IDLE').length,
    degradedCount: list.filter((o) => o.status === 'DEGRADED').length,
    errorCount: list.filter((o) => o.status === 'ERROR').length,
  };
}
