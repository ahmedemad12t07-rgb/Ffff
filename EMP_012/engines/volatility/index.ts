/**
 * ENGINE 005 – Volatility, Downside Deviation & Risk-Adjusted Ratios Engine
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import { decimalMean, roundTo, sampleStdDev } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface VolatilityMetricsResult {
  sampleSize: number;
  meanReturn: number | null;
  volatilitySample: number | null;
  downsideDeviation: number | null;
  upsideVolatility: number | null;
  sharpePerTrade: number | null;
  annualizedSharpeProxy: number | null;
  sortinoPerTrade: number | null;
  annualizedSortinoProxy: number | null;
  gainToPainRatio: number | null;
  omegaRatioAtMar: number | null;
  rollingVolatility20: Array<{ index: number; volatility: number }>;
  annualizationFactorUsed: number;
}

export function runEngine005Volatility(
  returns: number[],
  options: { riskFreePerPeriod?: number; marPerPeriod?: number; periodsPerYear?: number } = {}
): EngineOutputEnvelope<VolatilityMetricsResult> {
  const rf = options.riskFreePerPeriod ?? 0;
  const mar = options.marPerPeriod ?? 0;
  const periodsPerYear = options.periodsPerYear ?? 252;
  const n = returns.length;
  const edgeCases: string[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  if (n === 0) {
    blockingReasons.push('EMPTY_SERIES');
    edgeCases.push('EMPTY_DATASET');
  } else if (n === 1) {
    edgeCases.push('SINGLE_OBSERVATION');
    warnings.push('n=1: sample standard deviation and risk-adjusted ratios are undefined (null).');
  }

  const mean = decimalMean(returns);
  const sd = sampleStdDev(returns, 1);

  if (sd === 0) {
    edgeCases.push('ZERO_VARIANCE');
    warnings.push('Zero variance detected: Sharpe & Sortino ratios are undefined (null).');
  }

  let downsideDev: number | null = null;
  let upsideVol: number | null = null;
  if (n >= 2) {
    const ddSq = returns.reduce((acc, r) => {
      const diff = Math.min(0, r - mar);
      return acc + diff * diff;
    }, 0);
    downsideDev = Math.sqrt(ddSq / n);

    const upSq = returns.reduce((acc, r) => {
      const diff = Math.max(0, r - mar);
      return acc + diff * diff;
    }, 0);
    upsideVol = Math.sqrt(upSq / n);
  }

  const sharpePerTrade = mean !== null && sd !== null && sd > 0 ? (mean - rf) / sd : null;
  const annSharpe = sharpePerTrade !== null ? sharpePerTrade * Math.sqrt(periodsPerYear) : null;

  const sortinoPerTrade =
    mean !== null && downsideDev !== null && downsideDev > 0 ? (mean - mar) / downsideDev : null;
  const annSortino = sortinoPerTrade !== null ? sortinoPerTrade * Math.sqrt(periodsPerYear) : null;

  if (downsideDev === 0 && n >= 2) {
    edgeCases.push('ZERO_DOWNSIDE_DEVIATION');
    warnings.push('Zero downside deviation below MAR: Sortino ratio undefined (null).');
  }

  const totalNet = returns.reduce((a, b) => a + b, 0);
  const sumAbsLosses = returns.filter((r) => r < 0).reduce((a, b) => a + Math.abs(b), 0);
  const gainToPainRatio = sumAbsLosses > 0 ? totalNet / sumAbsLosses : null;

  const gainsAboveMar = returns.filter((r) => r > mar).reduce((a, b) => a + (b - mar), 0);
  const lossesBelowMar = returns.filter((r) => r < mar).reduce((a, b) => a + (mar - b), 0);
  const omegaRatio = lossesBelowMar > 0 ? gainsAboveMar / lossesBelowMar : null;

  const window = Math.min(20, Math.max(3, Math.floor(n / 4)));
  const rollingVol: Array<{ index: number; volatility: number }> = [];
  if (n >= window && window >= 3) {
    for (let i = window - 1; i < n; i++) {
      const slice = returns.slice(i - window + 1, i + 1);
      const s = sampleStdDev(slice, 1);
      if (s !== null) {
        rollingVol.push({ index: i + 1, volatility: roundTo(s, 6) });
      }
    }
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_005',
    engineCode: 'ENG-005',
    engineName: 'Volatility, Downside Deviation & Risk-Adjusted Ratios Engine',
    status: blockingReasons.length > 0 ? 'BLOCKED' : 'CALCULATED',
    unit: 'Return / Ratio',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      'SD=sqrt(Σ(r-μ)²/(n-1)); DownsideDev=sqrt((1/n)Σmin(0,r-MAR)²); Sharpe=(μ-rf)/SD; Sortino=(μ-MAR)/DownsideDev',
    assumptions: [
      {
        key: 'NON_ZERO_DISPERSION',
        description: 'Sharpe/Sortino require positive standard/downside deviation.',
        satisfied: sd !== null && sd > 0,
        impactIfViolated: 'Ratio explicitly returned as null rather than Infinity.',
      },
    ],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      sampleSize: n,
      meanReturn: mean !== null ? roundTo(mean, 6) : null,
      volatilitySample: sd !== null ? roundTo(sd, 6) : null,
      downsideDeviation: downsideDev !== null ? roundTo(downsideDev, 6) : null,
      upsideVolatility: upsideVol !== null ? roundTo(upsideVol, 6) : null,
      sharpePerTrade: sharpePerTrade !== null ? roundTo(sharpePerTrade, 6) : null,
      annualizedSharpeProxy: annSharpe !== null ? roundTo(annSharpe, 6) : null,
      sortinoPerTrade: sortinoPerTrade !== null ? roundTo(sortinoPerTrade, 6) : null,
      annualizedSortinoProxy: annSortino !== null ? roundTo(annSortino, 6) : null,
      gainToPainRatio: gainToPainRatio !== null ? roundTo(gainToPainRatio, 6) : null,
      omegaRatioAtMar: omegaRatio !== null ? roundTo(omegaRatio, 6) : null,
      rollingVolatility20: rollingVol,
      annualizationFactorUsed: periodsPerYear,
    },
  });
}
