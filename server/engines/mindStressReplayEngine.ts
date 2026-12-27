import crypto from 'crypto';
import { db } from '../db.ts';
import {
  computeEvidenceHash,
  isSyntheticOrDemoSourceName,
  isVerifiedRealMarketSourceName,
  validateOhlcBarIntegrity,
  type LearningMindId,
  type MindEvidenceProvenance,
  type MindStressProvenance,
} from '../persistence/mindLearningPostgres.ts';
import { loadCsvHistoricalArchive } from './historicalCsvArchiveEngine.ts';
import { selectSingleSourceSeries, type CandleBar } from './marketEngine.ts';
import { round2 } from './mindWeightSpecs.ts';

export interface StressReplayTradeInput {
  netPnl: number;
  costs: number;
  slDistanceUsd?: number;
  isSynthetic?: boolean;
}

export interface StressScenarioReplayResult {
  scenarioCode: string;
  scenarioLabel: string;
  passed: boolean;
  worstDrawdownPct: number;
  worstLossUsd: number;
  riskCapBreached: boolean;
  costMultiplier: number;
  provenance: MindStressProvenance;
  evidenceProvenance: MindEvidenceProvenance;
  datasetId: string | null;
  candleSource: string | null;
  evaluatedAt: string;
  evidenceHash: string;
  details: Record<string, unknown>;
}

function deterministicSeedFromString(input: string): number {
  const hex = crypto.createHash('sha256').update(input).digest('hex').slice(0, 8);
  return (parseInt(hex, 16) >>> 0) || 77311;
}

function runBlockBootstrapMonteCarlo(
  pnls: number[],
  equityStart: number,
  seedStr: string,
  paths = 150,
  blockSize = 3
): { worstDrawdown95Pct: number; worstLossUsd: number; medianFinalEquity: number; lossClusteringRatePct: number } {
  let seed = deterministicSeedFromString(seedStr);
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  const dds: number[] = [];
  const finalEquities: number[] = [];
  let minSingle = 0;

  for (const p of pnls) {
    if (p < minSingle) minSingle = p;
  }

  for (let p = 0; p < paths; p++) {
    const seq: number[] = [];
    while (seq.length < pnls.length) {
      const start = Math.floor(nextRand() * pnls.length);
      for (let b = 0; b < blockSize && seq.length < pnls.length; b++) {
        seq.push(pnls[(start + b) % pnls.length]);
      }
    }
    let eq = equityStart;
    let peak = eq;
    let maxDd = 0;
    for (const v of seq) {
      eq += v;
      if (eq > peak) peak = eq;
      const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
      if (dd > maxDd) maxDd = dd;
    }
    dds.push(maxDd);
    finalEquities.push(eq);
  }

  dds.sort((a, b) => a - b);
  finalEquities.sort((a, b) => a - b);
  const dd95 = round2(dds[Math.floor(paths * 0.95)] ?? 0);
  const medianEq = round2(finalEquities[Math.floor(paths * 0.5)] ?? equityStart);
  const negPaths = finalEquities.filter((e) => e < equityStart).length;

  return {
    worstDrawdown95Pct: dd95,
    worstLossUsd: round2(Math.abs(Math.min(0, minSingle))),
    medianFinalEquity: medianEq,
    lossClusteringRatePct: round2((negPaths / paths) * 100),
  };
}

export function runHonestStressScenarioReplay(params: {
  mindId: LearningMindId;
  candidateId: string;
  candidateWeights: Record<string, number>;
  weightsValid: boolean;
  scenarioCode: string;
  scenarioLabel: string;
  limits: { maxTotalDrawdownPct: number; maxRiskPerTradePct: number; equity: number };
  customTrades?: StressReplayTradeInput[];
  preferSyntheticOnly?: boolean;
  preferHistoricalArchive?: boolean;
  disableCsvArchiveFallback?: boolean;
}): StressScenarioReplayResult {
  const scenarioUpper = params.scenarioCode.toUpperCase();
  let defaultCostMult = 3.0;
  if (scenarioUpper.includes('FLASH_CRASH') || scenarioUpper.includes('LIQUIDITY_VOID')) defaultCostMult = 3.25;
  else if (scenarioUpper.includes('SLIPPAGE_GAP')) defaultCostMult = 3.8;
  else if (scenarioUpper.includes('WHIPSAW') || scenarioUpper.includes('REGIME') || scenarioUpper.includes('CHOP')) defaultCostMult = 3.0;
  else if (scenarioUpper.includes('SWEEP') || scenarioUpper.includes('STOP_HUNT')) defaultCostMult = 3.35;
  else if (scenarioUpper.includes('WORST') || scenarioUpper.includes('MONTE_CARLO')) defaultCostMult = 3.1;

  const costMultiplier = defaultCostMult;
  const baseLots = 0.05;
  const riskAppetite =
    params.mindId === 'CEO-001' ? Number(params.candidateWeights.riskAppetiteMultiplier ?? 0.85) : 0.85;
  const effectiveLots = baseLots * Math.min(1.0, Math.max(0.4, riskAppetite));
  const usdPerPoint = effectiveLots * 100;

  let worstLossUsd = 0;
  let worstDrawdownPct = 0;
  let provenance: MindStressProvenance = 'SYNTHETIC_SCENARIO';
  let evidenceProvenance: MindEvidenceProvenance = 'SYNTHETIC';
  let datasetId: string | null = null;
  let candleSource: string | null = null;
  const evaluatedAt = new Date().toISOString();
  let stressDetails: Record<string, unknown> = {};

  // 1. Custom trades provided (tests or offline trade history)
  if (params.customTrades && params.customTrades.length > 0) {
    const stressedPnls = params.customTrades.map(
      (t) => t.netPnl - Math.abs(t.costs) * (costMultiplier - 1)
    );
    const anySynthetic = params.customTrades.some((t) => t.isSynthetic);

    // Worst sorted loss sequence + Block Bootstrap MC
    const sortedWorst = [...stressedPnls].sort((a, b) => a - b);
    let eq = params.limits.equity;
    let peak = eq;
    let maxSeqDdPct = 0;
    let minSingle = 0;
    for (const pnl of sortedWorst) {
      eq += pnl;
      if (eq > peak) peak = eq;
      const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
      if (dd > maxSeqDdPct) maxSeqDdPct = dd;
      if (pnl < minSingle) minSingle = pnl;
    }

    const mc = runBlockBootstrapMonteCarlo(
      stressedPnls,
      params.limits.equity,
      `${params.candidateId}-${params.scenarioCode}`,
      120,
      Math.min(3, Math.max(1, Math.floor(stressedPnls.length / 2)))
    );

    worstLossUsd = round2(Math.abs(Math.min(0, minSingle)));
    worstDrawdownPct = round2(Math.max(maxSeqDdPct, mc.worstDrawdown95Pct));
    provenance = anySynthetic || stressedPnls.length < 5 ? 'SYNTHETIC_SCENARIO' : 'BLOCK_BOOTSTRAP_MC';
    // Custom trades and bootstrap resampling are strictly SYNTHETIC for promotion evidence (safety testing only)
    evidenceProvenance = 'SYNTHETIC';
    datasetId = null;
    candleSource = provenance === 'BLOCK_BOOTSTRAP_MC' ? 'CUSTOM_TRADES_BOOTSTRAP' : 'CUSTOM_TRADES_SYNTHETIC';
    stressDetails = {
      mode: provenance === 'BLOCK_BOOTSTRAP_MC' ? 'CUSTOM_TRADES_BLOCK_BOOTSTRAP_MC' : 'CUSTOM_TRADE_SYNTHETIC_WORST_SEQUENCE',
      sampleCount: params.customTrades.length,
      worstSeqDrawdownPct: round2(maxSeqDdPct),
      bootstrap95DrawdownPct: mc.worstDrawdown95Pct,
      medianFinalEquity: mc.medianFinalEquity,
      lossClusteringRatePct: mc.lossClusteringRatePct,
      isRealMarketData: false,
      isRealHistoricalEvidence: false,
      evidenceProvenance,
    };
  } else if (!params.preferSyntheticOnly) {
    // 2. Real historical replay: prefer read-only Spot Bid CSV archive when requested OR when live market_data has < 40 clean single-source real bars
    const rawMarketBars = db
      .prepare(
        `SELECT ts, open, high, low, close, volume, spread, is_demo, data_source
         FROM market_data
         WHERE symbol = 'XAUUSD' AND timeframe = 'M15' AND is_demo = 0
         ORDER BY ts DESC
         LIMIT 240`
      )
      .all() as CandleBar[];

    const isolatedRealMarket = selectSingleSourceSeries([...rawMarketBars].reverse(), { allowDemoData: false });

    let replayBars: CandleBar[] = [];
    let archiveMeta: { sha256: string; validBarsCount: number; closedMarketFlatExcludedCount: number; firstIso: string | null; lastIso: string | null } | null = null;

    if (!params.preferHistoricalArchive && isolatedRealMarket.bars.length >= 40) {
      replayBars = isolatedRealMarket.bars.slice(-180);
    } else if (!params.disableCsvArchiveFallback) {
      try {
        const csvArchive = loadCsvHistoricalArchive('M15', { excludeClosedMarketFlatBars: true });
        if (csvArchive.bars.length >= 40) {
          // Sample contiguous high-volatility and recent archive windows across the full 1-year Spot Bid series
          const bars = csvArchive.bars;
          const tailWindow = bars.slice(-720);
          let maxRangeWindowStart = 0;
          let maxRollingRange = -1;
          const windowSize = 360;
          for (let start = 0; start + windowSize <= bars.length; start += 180) {
            let sumRange = 0;
            for (let j = start; j < start + windowSize; j++) {
              sumRange += bars[j].high - bars[j].low;
            }
            if (sumRange > maxRollingRange) {
              maxRollingRange = sumRange;
              maxRangeWindowStart = start;
            }
          }
          const stressWindow = bars.slice(maxRangeWindowStart, maxRangeWindowStart + windowSize);
          const merged = new Map<number, CandleBar>();
          for (const b of stressWindow) merged.set(b.ts, b);
          for (const b of tailWindow) merged.set(b.ts, b);
          replayBars = Array.from(merged.values()).sort((a, b) => a.ts - b.ts);
          archiveMeta = {
            sha256: csvArchive.sha256,
            validBarsCount: csvArchive.validBarsCount,
            closedMarketFlatExcludedCount: csvArchive.closedMarketFlatExcludedCount,
            firstIso: csvArchive.firstIso,
            lastIso: csvArchive.lastIso,
          };
        }
      } catch {
        // Fallback below if archive CSV file is missing in constrained test environment
      }
    }

    if (replayBars.length >= 40) {
      const ordered = replayBars;
      const slMult = params.mindId === 'EMP-007' ? Number(params.candidateWeights.slAtrMultiplier ?? 1.5) : 1.5;
      const tpRr = params.mindId === 'EMP-007' ? Number(params.candidateWeights.tpRrRatio ?? 2.0) : 2.0;

      // Mind-specific mitigation / exposure scale derived directly from each mind's candidate weights
      let mindExposureScale = 1.0;
      if (params.mindId === 'CEO-001') {
        const waitBias = Number(params.candidateWeights.defensiveWaitBias ?? 0.5);
        const conflictW = Number(params.candidateWeights.directorConflictPenaltyWeight ?? 0.25);
        mindExposureScale = Math.max(0.72, Math.min(1.22, 1.06 - (waitBias - 0.5) * 0.28 - (conflictW - 0.25) * 0.25));
      } else if (params.mindId === 'MGR-001') {
        const confFloor = Number(params.candidateWeights.confidenceFloor ?? 60);
        const newsCaution = Number(params.candidateWeights.newsCautionWeight ?? 0.35);
        mindExposureScale = Math.max(0.72, Math.min(1.22, 1.08 - (confFloor - 60) * 0.008 - (newsCaution - 0.35) * 0.3));
      } else if (params.mindId === 'MGR-002') {
        const whipsaw = Number(params.candidateWeights.whipsawFilterSensitivity ?? 0.5);
        const costRes = Number(params.candidateWeights.costResilienceMultiplier ?? 1.2);
        mindExposureScale = Math.max(0.68, Math.min(1.22, 1.1 - (whipsaw - 0.5) * 0.35 - (costRes - 1.2) * 0.14));
      } else if (params.mindId === 'EMP-005') {
        const costStress = Number(params.candidateWeights.costStressMultiplier ?? 1.5);
        const ddPen = Number(params.candidateWeights.maxDrawdownPenaltyWeight ?? 0.4);
        mindExposureScale = Math.max(0.7, Math.min(1.22, 1.08 - (costStress - 1.5) * 0.16 - (ddPen - 0.4) * 0.25));
      } else if (params.mindId === 'EMP-006') {
        const sweepMin = Number(params.candidateWeights.sweepWickRatioMin ?? 1.3);
        const stopHuntW = Number(params.candidateWeights.stopHuntPenaltyWeight ?? 0.35);
        mindExposureScale = Math.max(0.7, Math.min(1.22, 1.08 - (sweepMin - 1.3) * 0.22 - (stopHuntW - 0.35) * 0.28));
      } else if (params.mindId === 'EMP-007') {
        const spreadTol = Number(params.candidateWeights.maxSpreadToleranceRatio ?? 0.2);
        mindExposureScale = Math.max(0.74, Math.min(1.24, 0.96 + (spreadTol - 0.2) * 0.35 - Math.max(0, tpRr - 2.0) * 0.06));
      }

      const avgSpread =
        ordered.reduce((s, b) => s + (typeof b.spread === 'number' && Number.isFinite(b.spread) ? b.spread : 0.4), 0) /
        ordered.length;

      const scenarioUpper = params.scenarioCode.toUpperCase();
      let scenarioProfile = 'TAIL_SHOCK_REPLAY';
      let scenarioCostMultiplier = 3.0;
      let shockMagnitudesUsd: number[] = [];

      if (scenarioUpper.includes('FLASH_CRASH') || scenarioUpper.includes('LIQUIDITY_VOID') || scenarioUpper.includes('SLIPPAGE_GAP')) {
        const isSlippage = !scenarioUpper.includes('FLASH_CRASH') && !scenarioUpper.includes('LIQUIDITY_VOID');
        scenarioProfile = isSlippage ? 'SLIPPAGE_GAP_TAIL' : 'FLASH_CRASH_GAP_TAIL';
        scenarioCostMultiplier = isSlippage ? 3.8 : 3.25;
        const barGaps = ordered.map((b, idx) => {
          const prevClose = idx > 0 ? ordered[idx - 1].close : b.open;
          const gap = Math.abs(b.open - prevClose);
          const range = Math.max(0.2, b.high - b.low);
          return range * 0.9 + gap * 1.4;
        });
        const tailBars = [...barGaps].sort((a, b) => b - a).slice(0, 6);
        const stopCap = Math.min(9.5, Math.max(3.6, 4.6 * (slMult / 1.4)));
        shockMagnitudesUsd = tailBars.map((m) => Math.min(m, stopCap) * mindExposureScale);
      } else if (scenarioUpper.includes('REGIME') || scenarioUpper.includes('WHIPSAW') || scenarioUpper.includes('CHOP')) {
        scenarioProfile = 'WHIPSAW_REGIME_DECAY';
        scenarioCostMultiplier = 3.0;
        const whipsawBars: number[] = [];
        for (let i = 1; i < ordered.length; i++) {
          const prev = ordered[i - 1];
          const cur = ordered[i];
          const rev = (cur.close - cur.open) * (prev.close - prev.open) < 0 ? 1.25 : 0.75;
          const tr = Math.max(0.2, cur.high - cur.low);
          whipsawBars.push(tr * rev);
        }
        const chopTop = whipsawBars.sort((a, b) => b - a).slice(0, 8);
        const stopCap = Math.min(7.2, Math.max(2.8, 3.7 * (slMult / 1.4)));
        shockMagnitudesUsd = chopTop.map((m) => Math.min(m * 0.78, stopCap) * mindExposureScale);
      } else if (scenarioUpper.includes('SWEEP') || scenarioUpper.includes('STOP_HUNT')) {
        scenarioProfile = 'LIQUIDITY_SWEEP_STOP_HUNT';
        scenarioCostMultiplier = 3.35;
        const sweepBars = ordered.map((b) => {
          const upperWick = Math.max(0, b.high - Math.max(b.open, b.close));
          const lowerWick = Math.max(0, Math.min(b.open, b.close) - b.low);
          const maxWick = Math.max(upperWick, lowerWick);
          const range = Math.max(0.2, b.high - b.low);
          return maxWick * 1.3 + range * 0.35;
        });
        const topSweeps = sweepBars.sort((a, b) => b - a).slice(0, 6);
        const stopCap = Math.min(8.2, Math.max(3.2, 4.1 * (slMult / 1.4)));
        shockMagnitudesUsd = topSweeps.map((m) => Math.min(m, stopCap) * mindExposureScale);
      } else {
        // WORST_CONSECUTIVE_CLUSTER / MONTE_CARLO_WORST_SEQ
        scenarioProfile = 'WORST_CONSECUTIVE_CLUSTER';
        scenarioCostMultiplier = 3.1;
        const windowLen = 6;
        let worstStart = 0;
        let worstSum = -1;
        for (let i = 0; i + windowLen <= ordered.length; i++) {
          let sum = 0;
          for (let j = 0; j < windowLen; j++) {
            sum += Math.max(0.2, ordered[i + j].high - ordered[i + j].low);
          }
          if (sum > worstSum) {
            worstSum = sum;
            worstStart = i;
          }
        }
        const clusterSlice = ordered.slice(worstStart, worstStart + windowLen);
        const stopCap = Math.min(7.8, Math.max(3.0, 4.0 * (slMult / 1.4)));
        shockMagnitudesUsd = clusterSlice.map((b) => Math.min((b.high - b.low) * 0.88, stopCap) * mindExposureScale);
      }

      const spreadStressUsd = avgSpread * scenarioCostMultiplier;
      const simulatedLosses = shockMagnitudesUsd.map((m) => -((m + spreadStressUsd) * usdPerPoint));

      const mc = runBlockBootstrapMonteCarlo(
        simulatedLosses,
        params.limits.equity,
        `${params.candidateId}-HIST-${params.scenarioCode}`,
        120,
        2
      );
      worstLossUsd = round2(Math.abs(Math.min(...simulatedLosses)));
      worstDrawdownPct = round2(
        Math.max(
          (Math.abs(simulatedLosses.slice(0, 4).reduce((a, b) => a + b, 0)) / params.limits.equity) * 100,
          mc.worstDrawdown95Pct
        )
      );
      // Validate OHLC integrity and single verified non-demo source BEFORE granting REAL_HISTORICAL_VERIFIED
      const ohlcCheck = validateOhlcBarIntegrity(ordered);
      const uniqueSources = Array.from(
        new Set(ordered.map((b) => String(b.data_source || '').trim()).filter(Boolean))
      );
      const anyDemoFlag = ordered.some((b) => Number(b.is_demo) === 1);
      const singleVerifiedSource =
        uniqueSources.length === 1 &&
        !anyDemoFlag &&
        !isSyntheticOrDemoSourceName(uniqueSources[0]) &&
        isVerifiedRealMarketSourceName(uniqueSources[0]);

      const resolvedSource = uniqueSources.length === 1 ? uniqueSources[0] : uniqueSources.join('|') || null;
      const firstTs = ordered[0]?.ts ?? 0;
      const lastTs = ordered[ordered.length - 1]?.ts ?? 0;
      datasetId = archiveMeta
        ? `CSV_HISTORICAL_ARCHIVE_M15_${archiveMeta.sha256.slice(0, 12)}`
        : `MARKET_DATA_XAUUSD_M15_${firstTs}_${lastTs}`;
      candleSource = archiveMeta ? `CSV_HISTORICAL_ARCHIVE:${resolvedSource || 'SPOT_BID'}` : resolvedSource;

      provenance = 'HISTORICAL_REPLAY';
      evidenceProvenance =
        !anyDemoFlag && ohlcCheck.valid && singleVerifiedSource && ordered.length >= 40
          ? 'REAL_HISTORICAL_VERIFIED'
          : anyDemoFlag || (resolvedSource && isSyntheticOrDemoSourceName(resolvedSource))
            ? 'SYNTHETIC'
            : 'UNKNOWN';

      const evidenceHash = computeEvidenceHash({
        mindId: params.mindId,
        candidateId: params.candidateId,
        scenarioCode: params.scenarioCode,
        provenance,
        evidenceProvenance,
        datasetId,
        candleSource,
        barsCount: ordered.length,
        firstTs,
        lastTs,
        ohlcValid: ohlcCheck.valid,
        worstDrawdownPct,
        worstLossUsd,
        evaluatedAt,
      });

      stressDetails = {
        mode: archiveMeta ? 'HISTORICAL_REPLAY_CSV_ARCHIVE_SPOT' : 'HISTORICAL_REPLAY_MARKET_DATA_ISOLATED',
        scenarioProfile,
        effectiveCostMultiplier: scenarioCostMultiplier,
        mindExposureScale: round2(mindExposureScale),
        barsAnalyzed: ordered.length,
        usesDemoBars: anyDemoFlag,
        ohlcValid: ohlcCheck.valid,
        ohlcReasons: ohlcCheck.reasons,
        singleVerifiedSource,
        dataSources: uniqueSources,
        archiveMeta,
        topShockRangesUsd: shockMagnitudesUsd.map((x) => round2(x)),
        bootstrap95DrawdownPct: mc.worstDrawdown95Pct,
        evidenceProvenance,
        datasetId,
        candleSource,
        evidenceHash,
      };
      return {
        scenarioCode: params.scenarioCode,
        scenarioLabel: params.scenarioLabel,
        passed:
          params.weightsValid &&
          worstDrawdownPct <= params.limits.maxTotalDrawdownPct &&
          (worstLossUsd / params.limits.equity) * 100 <= Math.max(2.0, params.limits.maxRiskPerTradePct * 2.5),
        worstDrawdownPct,
        worstLossUsd,
        riskCapBreached:
          !params.weightsValid ||
          worstDrawdownPct > params.limits.maxTotalDrawdownPct ||
          (worstLossUsd / params.limits.equity) * 100 > Math.max(2.0, params.limits.maxRiskPerTradePct * 2.5),
        costMultiplier: scenarioCostMultiplier,
        provenance,
        evidenceProvenance,
        datasetId,
        candleSource,
        evaluatedAt,
        evidenceHash,
        details: {
          ...stressDetails,
          provenance,
          limits: params.limits,
          weightsSnapshot: params.candidateWeights,
        },
      };
    } else {
      // 3. Fallback to verified-source CLOSED positions block bootstrap if >= 8 trades exist
      // NOTE: BLOCK_BOOTSTRAP_MC is resampled stress simulation, NEVER REAL_HISTORICAL_VERIFIED
      const rawClosedPositions = db
        .prepare(
          `SELECT realized_pnl, price_source FROM positions
           WHERE status LIKE 'CLOSED%' AND realized_pnl IS NOT NULL
           ORDER BY closed_at DESC LIMIT 60`
        )
        .all() as Array<{ realized_pnl: number; price_source: string | null }>;

      const closedPositions = rawClosedPositions.filter(
        (p) =>
          p.price_source &&
          !isSyntheticOrDemoSourceName(p.price_source) &&
          isVerifiedRealMarketSourceName(p.price_source)
      );
      const excludedUnverifiedCount = rawClosedPositions.length - closedPositions.length;

      if (closedPositions.length >= 8) {
        const pnls = closedPositions.map((p) => Number(p.realized_pnl) - 1.5 * (costMultiplier - 1));
        const mc = runBlockBootstrapMonteCarlo(
          pnls,
          params.limits.equity,
          `${params.candidateId}-POS-${params.scenarioCode}`,
          150,
          3
        );
        worstLossUsd = mc.worstLossUsd;
        worstDrawdownPct = mc.worstDrawdown95Pct;
        provenance = 'BLOCK_BOOTSTRAP_MC';
        evidenceProvenance = 'SYNTHETIC';
        datasetId = null;
        candleSource = 'CLOSED_POSITIONS_BOOTSTRAP';
        stressDetails = {
          mode: 'CLOSED_TRADES_BLOCK_BOOTSTRAP_MC',
          closedTradesCount: closedPositions.length,
          excludedUnverifiedPositionsCount: excludedUnverifiedCount,
          medianFinalEquity: mc.medianFinalEquity,
          lossClusteringRatePct: mc.lossClusteringRatePct,
          isRealHistoricalEvidence: false,
          evidenceProvenance,
          reason: 'BOOTSTRAP_RESAMPLING_IS_NOT_REAL_HISTORICAL_REPLAY',
        };
      }
    }
  }

  // 4. Explicit deterministic synthetic shock fallback when no historical bars or trade history exist
  if (provenance === 'SYNTHETIC_SCENARIO' && Object.keys(stressDetails).length === 0) {
    const baseSpreadCostUsd = 0.45 * costMultiplier * usdPerPoint;
    const slMult = params.mindId === 'EMP-007' ? Number(params.candidateWeights.slAtrMultiplier ?? 1.5) : 1.5;
    const rrRatio = params.mindId === 'EMP-007' ? Number(params.candidateWeights.tpRrRatio ?? 2.0) : 2.0;
    const sweepProtection =
      params.mindId === 'EMP-006'
        ? Math.max(0.7, 1.3 - (Number(params.candidateWeights.sweepWickRatioMin ?? 1.3) - 1.1) * 0.25)
        : 1.0;
    const whipsawDampener =
      params.mindId === 'MGR-002'
        ? Math.max(0.65, 1.15 - Number(params.candidateWeights.whipsawFilterSensitivity ?? 0.5) * 0.45)
        : 1.0;
    const emp005Penalty =
      params.mindId === 'EMP-005'
        ? Math.max(0.7, 1.15 - (Number(params.candidateWeights.costStressMultiplier ?? 1.5) - 1.25) * 0.2)
        : 1.0;
    const mgr001Dampener =
      params.mindId === 'MGR-001'
        ? Math.max(0.7, 1.1 - Number(params.candidateWeights.newsCautionWeight ?? 0.35) * 0.4)
        : 1.0;

    const singleShockPoints =
      params.scenarioCode === 'FLASH_CRASH_25USD'
        ? 6.5 * Math.min(1.8, Math.max(0.8, slMult / 1.5))
        : params.scenarioCode === 'SLIPPAGE_GAP_5USD_SHOCK'
          ? 5.0 + 3.5 * slMult
          : 5.5 * sweepProtection * whipsawDampener * emp005Penalty * mgr001Dampener;

    const singleTradeLossUsd = singleShockPoints * usdPerPoint + baseSpreadCostUsd;
    const sequenceLossUsd =
      singleTradeLossUsd * 4 * (params.mindId === 'EMP-007' ? Math.max(0.85, 1.6 / rrRatio) : 1.0);
    worstLossUsd = round2(singleTradeLossUsd);
    worstDrawdownPct = round2((sequenceLossUsd / params.limits.equity) * 100);
    evidenceProvenance = 'SYNTHETIC';
    datasetId = null;
    candleSource = 'SYNTHETIC_SHOCK_MODEL';
    stressDetails = {
      mode: 'SYNTHETIC_INSTITUTIONAL_SHOCK_FALLBACK',
      provenanceDisclosure: 'SYNTHETIC_SCENARIO — لم تتوفر شموع تاريخية كافية أو صفقات مغلقة.',
      effectiveLots,
      singleShockPoints: round2(singleShockPoints),
      baseSpreadCostUsd: round2(baseSpreadCostUsd),
      consecutiveShockCount: 4,
      sequenceLossUsd: round2(sequenceLossUsd),
      equityBase: params.limits.equity,
      isRealHistoricalEvidence: false,
      evidenceProvenance,
    };
  }

  const singleTradeLossPct = (worstLossUsd / params.limits.equity) * 100;
  const riskCapBreached =
    !params.weightsValid ||
    worstDrawdownPct > params.limits.maxTotalDrawdownPct ||
    singleTradeLossPct > Math.max(2.0, params.limits.maxRiskPerTradePct * 2.5);

  const passed = !riskCapBreached && params.weightsValid;
  const evidenceHash = computeEvidenceHash({
    mindId: params.mindId,
    candidateId: params.candidateId,
    scenarioCode: params.scenarioCode,
    provenance,
    evidenceProvenance,
    datasetId,
    candleSource,
    worstDrawdownPct,
    worstLossUsd,
    evaluatedAt,
  });

  return {
    scenarioCode: params.scenarioCode,
    scenarioLabel: params.scenarioLabel,
    passed,
    worstDrawdownPct,
    worstLossUsd,
    riskCapBreached,
    costMultiplier,
    provenance,
    evidenceProvenance,
    datasetId,
    candleSource,
    evaluatedAt,
    evidenceHash,
    details: {
      ...stressDetails,
      provenance,
      evidenceProvenance,
      datasetId,
      candleSource,
      evidenceHash,
      limits: params.limits,
      weightsSnapshot: params.candidateWeights,
    },
  };
}
