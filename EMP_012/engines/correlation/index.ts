/**
 * ENGINE 014 – Correlation & Co-Movement Risk Engine
 * Computes Pearson, Spearman, Kendall correlations, rolling correlation,
 * and drawdown-regime correlation breakdown delta.
 */
import type { EngineOutputEnvelope, NormalizedTradeRecord } from '../../types/index.ts';
import {
  kendallTau,
  pearsonCorrelation,
  roundTo,
  spearmanCorrelation,
} from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface CorrelationPairSummary {
  pairLabel: string;
  pearsonR: number | null;
  spearmanRho: number | null;
  kendallTau: number | null;
  sampleSize: number;
}

export interface CorrelationMetricsResult {
  sampleSize: number;
  pairs: CorrelationPairSummary[];
  rollingPnlVsAbsCostCorr: Array<{ endIndex: number; pearsonR: number }>;
  normalRegimePnlVsDurationCorr: number | null;
  drawdownRegimePnlVsDurationCorr: number | null;
  regimeCorrelationShiftDelta: number | null;
  correlationBreakdownWarning: boolean;
}

export function runEngine014Correlation(
  trades: NormalizedTradeRecord[],
  externalSeries?: { label: string; values: number[] }
): EngineOutputEnvelope<CorrelationMetricsResult> {
  const n = trades.length;
  const edgeCases: string[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  if (n < 5) {
    if (n === 0) blockingReasons.push('EMPTY_DATASET');
    else edgeCases.push('SMALL_SAMPLE_CORRELATION');
    warnings.push(`Sample size n=${n}: correlation requires >= 5 matched observations for stability.`);
  }

  const pnl = trades.map((t) => t.netPnl);
  const holding = trades.map((t) => t.holdingMinutes);
  const absCost = trades.map((t) => Math.abs(t.totalExplicitCost ?? 0));
  const lots = trades.map((t) => t.volumeLots);

  const pairs: CorrelationPairSummary[] = [];
  const buildPair = (label: string, a: number[], b: number[]) => {
    const r = pearsonCorrelation(a, b);
    const rho = spearmanCorrelation(a, b);
    const tau = kendallTau(a, b);
    return {
      pairLabel: label,
      pearsonR: r !== null ? roundTo(r, 6) : null,
      spearmanRho: rho !== null ? roundTo(rho, 6) : null,
      kendallTau: tau !== null ? roundTo(tau, 6) : null,
      sampleSize: Math.min(a.length, b.length),
    };
  };

  if (n >= 2) {
    pairs.push(buildPair('NetPnL vs HoldingMinutes', pnl, holding));
    pairs.push(buildPair('NetPnL vs ExplicitCost', pnl, absCost));
    pairs.push(buildPair('NetPnL vs VolumeLots', pnl, lots));
    pairs.push(buildPair('NetPnL(t) vs NetPnL(t-1)', pnl.slice(1), pnl.slice(0, -1)));
    if (externalSeries && externalSeries.values.length === n) {
      pairs.push(buildPair(`NetPnL vs ${externalSeries.label}`, pnl, externalSeries.values));
    }
  }

  const rollingWindow = Math.min(15, Math.max(4, Math.floor(n / 3)));
  const rolling: Array<{ endIndex: number; pearsonR: number }> = [];
  if (n >= rollingWindow && rollingWindow >= 4) {
    for (let i = rollingWindow - 1; i < n; i++) {
      const r = pearsonCorrelation(
        pnl.slice(i - rollingWindow + 1, i + 1),
        absCost.slice(i - rollingWindow + 1, i + 1)
      );
      if (r !== null) {
        rolling.push({ endIndex: i + 1, pearsonR: roundTo(r, 4) });
      }
    }
  }

  // Drawdown-regime split
  let eq = 10_000;
  let peak = eq;
  const normalIndices: number[] = [];
  const ddIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    eq += pnl[i];
    if (eq >= peak) {
      peak = eq;
      normalIndices.push(i);
    } else {
      ddIndices.push(i);
    }
  }

  const normalCorr =
    normalIndices.length >= 3
      ? pearsonCorrelation(
          normalIndices.map((idx) => pnl[idx]),
          normalIndices.map((idx) => holding[idx])
        )
      : null;
  const ddCorr =
    ddIndices.length >= 3
      ? pearsonCorrelation(
          ddIndices.map((idx) => pnl[idx]),
          ddIndices.map((idx) => holding[idx])
        )
      : null;

  const shiftDelta = normalCorr !== null && ddCorr !== null ? Math.abs(ddCorr - normalCorr) : null;
  const breakdownWarning = shiftDelta !== null && shiftDelta >= 0.35;
  if (breakdownWarning) {
    warnings.push(
      `Regime correlation shift detected (delta=${roundTo(shiftDelta!, 3)}): co-movement changes inside drawdowns.`
    );
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_014',
    engineCode: 'ENG-014',
    engineName: 'Correlation & Co-Movement Risk Engine',
    status: blockingReasons.length > 0 ? 'BLOCKED' : 'CALCULATED',
    unit: 'Correlation [-1,1]',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription: 'Pearson r, Spearman rank rho, Kendall tau, rolling window & drawdown-regime delta',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      sampleSize: n,
      pairs,
      rollingPnlVsAbsCostCorr: rolling,
      normalRegimePnlVsDurationCorr: normalCorr !== null ? roundTo(normalCorr, 6) : null,
      drawdownRegimePnlVsDurationCorr: ddCorr !== null ? roundTo(ddCorr, 6) : null,
      regimeCorrelationShiftDelta: shiftDelta !== null ? roundTo(shiftDelta, 6) : null,
      correlationBreakdownWarning: breakdownWarning,
    },
  });
}
