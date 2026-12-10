/**
 * ENGINE 009 – Monte Carlo Simulation Engine
 * Supports IID Bootstrap, Circular Block Bootstrap, Stationary Block Bootstrap,
 * Parametric Normal, and Parametric Student-t with deterministic Mulberry32 PRNG,
 * MCSE convergence diagnostics, and ruin probabilities.
 */
import type { EngineOutputEnvelope, MonteCarloConfig } from '../../types/index.ts';
import {
  createMulberry32,
  decimalMean,
  quantileLinear,
  roundTo,
  sampleStandardNormal,
  sampleStdDev,
  sampleStudentT,
} from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface MonteCarloMetricsResult {
  mode: MonteCarloConfig['mode'];
  seed: number;
  iterations: number;
  horizonTrades: number;
  initialCapital: number;
  blockLengthUsed: number | null;
  terminalEquityDistribution: {
    mean: number;
    median: number;
    p05: number;
    p25: number;
    p75: number;
    p95: number;
    min: number;
    max: number;
    probProfitPct: number;
    mcseTerminalMean: number;
  };
  maxDrawdownDistributionPct: {
    mean: number;
    median: number;
    p90: number;
    p95: number;
    p99: number;
    worst: number;
    mcseMaxDdP95Proxy: number;
  };
  ruinProbabilities: Array<{
    thresholdLossPct: number;
    probability: number;
    mcse: number;
  }>;
  equityFanChart: Array<{
    step: number;
    p05: number;
    p25: number;
    p50: number;
    p75: number;
    p95: number;
  }>;
}

export function runEngine009MonteCarlo(
  returns: number[],
  configInput?: Partial<MonteCarloConfig>
): EngineOutputEnvelope<MonteCarloMetricsResult> {
  const config: MonteCarloConfig = {
    mode: configInput?.mode ?? 'IID_BOOTSTRAP',
    iterations: Math.min(25_000, Math.max(100, configInput?.iterations ?? 2000)),
    horizonTrades: Math.min(5_000, Math.max(5, configInput?.horizonTrades ?? Math.max(50, returns.length))),
    seed: configInput?.seed ?? 42012,
    initialCapital: configInput?.initialCapital ?? 10_000,
    blockLength: configInput?.blockLength ?? Math.max(3, Math.min(20, Math.round(Math.cbrt(Math.max(1, returns.length))))),
    ruinThresholdsPct: configInput?.ruinThresholdsPct ?? [25, 30, 50, 100],
    costMultiplier: configInput?.costMultiplier ?? 1,
    studentTDf: configInput?.studentTDf ?? 5,
    slippageShockExtraPerTrade: configInput?.slippageShockExtraPerTrade ?? 0,
  };

  const n = returns.length;
  const edgeCases: string[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  if (n === 0) {
    blockingReasons.push('EMPTY_SERIES');
    edgeCases.push('EMPTY_DATASET');
    return buildEngineEnvelope({
      engineId: 'ENGINE_009',
      engineCode: 'ENG-009',
      engineName: 'Monte Carlo Simulation Engine',
      status: 'BLOCKED',
      unit: 'USC / % / Probability',
      dataBasis: 'NET',
      sampleSize: 0,
      formulaDescription: 'Seeded Mulberry32 path simulation',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      seed: config.seed,
      metrics: {
        mode: config.mode,
        seed: config.seed,
        iterations: config.iterations,
        horizonTrades: config.horizonTrades,
        initialCapital: config.initialCapital,
        blockLengthUsed: null,
        terminalEquityDistribution: {
          mean: 0,
          median: 0,
          p05: 0,
          p25: 0,
          p75: 0,
          p95: 0,
          min: 0,
          max: 0,
          probProfitPct: 0,
          mcseTerminalMean: 0,
        },
        maxDrawdownDistributionPct: {
          mean: 0,
          median: 0,
          p90: 0,
          p95: 0,
          p99: 0,
          worst: 0,
          mcseMaxDdP95Proxy: 0,
        },
        ruinProbabilities: [],
        equityFanChart: [],
      },
    });
  }

  if (n < 15) {
    warnings.push(`Small base sample n=${n}: bootstrap percentiles may exhibit discrete clustering.`);
  }

  const adjustedReturns = returns.map((r) => r - config.slippageShockExtraPerTrade!);
  const meanVal = decimalMean(adjustedReturns)!;
  const sdVal = sampleStdDev(adjustedReturns, 1) ?? 0;
  if (sdVal === 0 && (config.mode === 'PARAMETRIC_NORMAL' || config.mode === 'PARAMETRIC_STUDENT_T')) {
    edgeCases.push('ZERO_VARIANCE_PARAMETRIC');
    warnings.push('Zero standard deviation in base series; parametric simulation paths collapse to constant drift.');
  }

  const rng = createMulberry32(config.seed);
  const terminalEquities = new Array<number>(config.iterations);
  const maxDdsPct = new Array<number>(config.iterations);
  const ruinCounts = new Map<number, number>(config.ruinThresholdsPct!.map((t) => [t, 0]));

  // Fan chart checkpoints (up to 25 steps across horizon)
  const fanStepsCount = Math.min(25, config.horizonTrades);
  const fanIndices: number[] = [];
  for (let s = 1; s <= fanStepsCount; s++) {
    fanIndices.push(Math.max(1, Math.round((s * config.horizonTrades) / fanStepsCount)));
  }
  const uniqueFanSteps = Array.from(new Set(fanIndices));
  const fanBuckets = new Map<number, number[]>(uniqueFanSteps.map((s) => [s, new Array<number>(config.iterations)]));
  const fanSet = new Set(uniqueFanSteps);

  const blk = Math.max(2, Math.min(n, config.blockLength ?? 5));
  const geomStopProb = 1 / blk;

  for (let it = 0; it < config.iterations; it++) {
    let eq = config.initialCapital;
    let peak = eq;
    let maxDdPct = 0;
    const hitThresholds = new Set<number>();

    let blockIdx = Math.floor(rng() * n);
    let posInBlock = 0;

    for (let step = 1; step <= config.horizonTrades; step++) {
      let pnl = 0;
      if (config.mode === 'IID_BOOTSTRAP') {
        pnl = adjustedReturns[Math.floor(rng() * n)];
      } else if (config.mode === 'CIRCULAR_BLOCK_BOOTSTRAP') {
        if (posInBlock >= blk) {
          blockIdx = Math.floor(rng() * n);
          posInBlock = 0;
        }
        pnl = adjustedReturns[(blockIdx + posInBlock) % n];
        posInBlock++;
      } else if (config.mode === 'STATIONARY_BLOCK_BOOTSTRAP') {
        if (step === 1 || rng() < geomStopProb) {
          blockIdx = Math.floor(rng() * n);
        } else {
          blockIdx = (blockIdx + 1) % n;
        }
        pnl = adjustedReturns[blockIdx];
      } else if (config.mode === 'PARAMETRIC_NORMAL') {
        pnl = meanVal + sdVal * sampleStandardNormal(rng);
      } else {
        pnl = meanVal + sdVal * sampleStudentT(rng, config.studentTDf ?? 5);
      }

      eq += pnl;
      if (eq > peak) peak = eq;
      const ddPct = peak > 0 ? Math.min(100, ((peak - eq) / peak) * 100) : 100;
      if (ddPct > maxDdPct) maxDdPct = ddPct;

      const lossFromInitPct =
        config.initialCapital > 0 ? Math.max(0, ((config.initialCapital - eq) / config.initialCapital) * 100) : 100;

      for (const th of config.ruinThresholdsPct!) {
        if (!hitThresholds.has(th) && (lossFromInitPct >= th || (th >= 100 && eq <= 0))) {
          hitThresholds.add(th);
          ruinCounts.set(th, (ruinCounts.get(th) ?? 0) + 1);
        }
      }

      if (fanSet.has(step)) {
        fanBuckets.get(step)![it] = eq;
      }
    }

    terminalEquities[it] = eq;
    maxDdsPct[it] = maxDdPct;
  }

  const termMean = decimalMean(terminalEquities)!;
  const termSd = sampleStdDev(terminalEquities, 1) ?? 0;
  const profitCount = terminalEquities.filter((e) => e > config.initialCapital).length;
  const ddMean = decimalMean(maxDdsPct)!;
  const ddSd = sampleStdDev(maxDdsPct, 1) ?? 0;

  const equityFanChart = uniqueFanSteps.map((step) => {
    const vals = fanBuckets.get(step)!;
    return {
      step,
      p05: roundTo(quantileLinear(vals, 0.05)!, 2),
      p25: roundTo(quantileLinear(vals, 0.25)!, 2),
      p50: roundTo(quantileLinear(vals, 0.5)!, 2),
      p75: roundTo(quantileLinear(vals, 0.75)!, 2),
      p95: roundTo(quantileLinear(vals, 0.95)!, 2),
    };
  });

  const ruinProbabilities = config.ruinThresholdsPct!.map((th) => {
    const p = (ruinCounts.get(th) ?? 0) / config.iterations;
    const mcse = Math.sqrt((p * (1 - p)) / config.iterations);
    return {
      thresholdLossPct: th,
      probability: roundTo(p, 6),
      mcse: roundTo(mcse, 6),
    };
  });

  return buildEngineEnvelope({
    engineId: 'ENGINE_009',
    engineCode: 'ENG-009',
    engineName: 'Monte Carlo Simulation Engine',
    status: 'CALCULATED',
    unit: 'USC / % / Probability',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription: `Seeded Mulberry32 (${config.mode}), ${config.iterations} paths x ${config.horizonTrades} trades, MCSE = sd/sqrt(M)`,
    assumptions: [
      {
        key: 'REPRODUCIBLE_SEED',
        description: `Deterministic PRNG seed=${config.seed} guarantees exact replay.`,
        satisfied: true,
        impactIfViolated: 'Non-reproducible risk tails.',
      },
      {
        key: 'DEPENDENCE_PRESERVATION',
        description: 'Block bootstrap modes preserve short-range serial correlation; IID assumes independence.',
        satisfied: config.mode !== 'IID_BOOTSTRAP' || n >= 20,
        impactIfViolated: 'IID can understate clustered drawdown duration.',
      },
    ],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    seed: config.seed,
    metrics: {
      mode: config.mode,
      seed: config.seed,
      iterations: config.iterations,
      horizonTrades: config.horizonTrades,
      initialCapital: config.initialCapital,
      blockLengthUsed:
        config.mode === 'CIRCULAR_BLOCK_BOOTSTRAP' || config.mode === 'STATIONARY_BLOCK_BOOTSTRAP'
          ? blk
          : null,
      terminalEquityDistribution: {
        mean: roundTo(termMean, 2),
        median: roundTo(quantileLinear(terminalEquities, 0.5)!, 2),
        p05: roundTo(quantileLinear(terminalEquities, 0.05)!, 2),
        p25: roundTo(quantileLinear(terminalEquities, 0.25)!, 2),
        p75: roundTo(quantileLinear(terminalEquities, 0.75)!, 2),
        p95: roundTo(quantileLinear(terminalEquities, 0.95)!, 2),
        min: roundTo(Math.min(...terminalEquities), 2),
        max: roundTo(Math.max(...terminalEquities), 2),
        probProfitPct: roundTo((profitCount / config.iterations) * 100, 2),
        mcseTerminalMean: roundTo(termSd / Math.sqrt(config.iterations), 4),
      },
      maxDrawdownDistributionPct: {
        mean: roundTo(ddMean, 4),
        median: roundTo(quantileLinear(maxDdsPct, 0.5)!, 4),
        p90: roundTo(quantileLinear(maxDdsPct, 0.9)!, 4),
        p95: roundTo(quantileLinear(maxDdsPct, 0.95)!, 4),
        p99: roundTo(quantileLinear(maxDdsPct, 0.99)!, 4),
        worst: roundTo(Math.max(...maxDdsPct), 4),
        mcseMaxDdP95Proxy: roundTo(ddSd / Math.sqrt(config.iterations), 4),
      },
      ruinProbabilities,
      equityFanChart,
    },
  });
}
