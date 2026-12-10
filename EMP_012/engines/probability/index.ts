/**
 * ENGINE 002 – Trade Probability & Conditional Outcome Engine
 */
import type { EngineOutputEnvelope, NormalizedTradeRecord } from '../../types/index.ts';
import { roundTo } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface ConditionalBucketProbability {
  groupKey: string;
  bucket: string;
  trades: number;
  wins: number;
  losses: number;
  breakevens: number;
  winProbability: number | null;
  lossProbability: number | null;
  wilsonCi95Lower: number | null;
  wilsonCi95Upper: number | null;
}

export interface ProbabilityMetricsResult {
  totalTrades: number;
  winProbability: number | null;
  lossProbability: number | null;
  breakevenProbability: number | null;
  winRatePct: number | null;
  wilson95Interval: { lower: number | null; upper: number | null };
  conditionalBySide: ConditionalBucketProbability[];
  conditionalByTimeframe: ConditionalBucketProbability[];
  conditionalBySession: ConditionalBucketProbability[];
  conditionalByRegime: ConditionalBucketProbability[];
}

function wilsonScore95(wins: number, n: number): { lower: number | null; upper: number | null } {
  if (n <= 0) return { lower: null, upper: null };
  const z = 1.95996398454;
  const p = wins / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return {
    lower: roundTo(Math.max(0, center - half), 6),
    upper: roundTo(Math.min(1, center + half), 6),
  };
}

function summarizeGroup(
  trades: NormalizedTradeRecord[],
  groupKey: string,
  selector: (t: NormalizedTradeRecord) => string
): ConditionalBucketProbability[] {
  const map = new Map<string, NormalizedTradeRecord[]>();
  for (const t of trades) {
    const key = selector(t) || 'UNKNOWN';
    const arr = map.get(key) || [];
    arr.push(t);
    map.set(key, arr);
  }
  return Array.from(map.entries()).map(([bucket, items]) => {
    const wins = items.filter((i) => i.netPnl > 0).length;
    const losses = items.filter((i) => i.netPnl < 0).length;
    const be = items.filter((i) => i.netPnl === 0).length;
    const ci = wilsonScore95(wins, items.length);
    return {
      groupKey,
      bucket,
      trades: items.length,
      wins,
      losses,
      breakevens: be,
      winProbability: roundTo(wins / items.length, 6),
      lossProbability: roundTo(losses / items.length, 6),
      wilsonCi95Lower: ci.lower,
      wilsonCi95Upper: ci.upper,
    };
  });
}

export function runEngine002Probability(
  trades: NormalizedTradeRecord[]
): EngineOutputEnvelope<ProbabilityMetricsResult> {
  const n = trades.length;
  const edgeCases: string[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  if (n === 0) {
    blockingReasons.push('EMPTY_DATASET');
    edgeCases.push('EMPTY_DATASET');
    return buildEngineEnvelope({
      engineId: 'ENGINE_002',
      engineCode: 'ENG-002',
      engineName: 'Trade Probability & Conditional Outcome Engine',
      status: 'BLOCKED',
      unit: 'Probability [0,1]',
      dataBasis: 'NET',
      sampleSize: 0,
      formulaDescription: 'P(Win)=W/N; P(Loss)=L/N; Wilson 95% Binomial CI',
      assumptions: [
        {
          key: 'EXCHANGEABLE_OR_STRATIFIED_OUTCOMES',
          description: 'Empirical outcome frequencies estimate true probability only under stable regime.',
          satisfied: false,
          impactIfViolated: 'No trades available to compute frequencies.',
        },
      ],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        totalTrades: 0,
        winProbability: null,
        lossProbability: null,
        breakevenProbability: null,
        winRatePct: null,
        wilson95Interval: { lower: null, upper: null },
        conditionalBySide: [],
        conditionalByTimeframe: [],
        conditionalBySession: [],
        conditionalByRegime: [],
      },
    });
  }

  const wins = trades.filter((t) => t.netPnl > 0).length;
  const losses = trades.filter((t) => t.netPnl < 0).length;
  const be = trades.filter((t) => t.netPnl === 0).length;
  if (n < 30) {
    warnings.push(`Small sample size (n=${n} < 30): probability Wilson CI is wide.`);
  }
  const unknownRegimeCount = trades.filter((t) => !t.regimeTag).length;
  if (unknownRegimeCount > 0) {
    warnings.push(`${unknownRegimeCount} trade(s) lack verified EMP-010/EMP-009 regime tags -> grouped as UNKNOWN.`);
  }

  const ci = wilsonScore95(wins, n);

  return buildEngineEnvelope({
    engineId: 'ENGINE_002',
    engineCode: 'ENG-002',
    engineName: 'Trade Probability & Conditional Outcome Engine',
    status: 'CALCULATED',
    unit: 'Probability [0,1]',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription: 'P(Win)=W/N; P(Loss)=L/N; P(BE)=BE/N; P(Win|Condition)=W_c/N_c; Wilson 95% CI',
    assumptions: [
      {
        key: 'NON_INFERRED_LABELS',
        description: 'Regime & session labels are strictly sourced from input metadata or marked UNKNOWN.',
        satisfied: true,
        impactIfViolated: 'Misattributed conditional probabilities.',
      },
    ],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      totalTrades: n,
      winProbability: roundTo(wins / n, 6),
      lossProbability: roundTo(losses / n, 6),
      breakevenProbability: roundTo(be / n, 6),
      winRatePct: roundTo((wins / n) * 100, 4),
      wilson95Interval: ci,
      conditionalBySide: summarizeGroup(trades, 'side', (t) => t.side),
      conditionalByTimeframe: summarizeGroup(trades, 'timeframe', (t) => t.timeframe),
      conditionalBySession: summarizeGroup(trades, 'session', (t) => t.sessionTag || 'UNKNOWN'),
      conditionalByRegime: summarizeGroup(trades, 'regime', (t) => t.regimeTag || 'UNKNOWN'),
    },
  });
}
