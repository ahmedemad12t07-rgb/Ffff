/**
 * ENGINE 024 – Market Regime & Volatility Risk Breakdown Engine
 * Stratifies performance and tail risk strictly using verified EMP-010/EMP-009 tags.
 * Never fabricates regime tags when missing; classifies missing tags as UNKNOWN.
 */
import type { EngineOutputEnvelope, NormalizedTradeRecord } from '../../types/index.ts';
import { decimalMean, roundTo } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';
import { runEngine006Drawdown } from '../drawdown/index.ts';
import { runEngine011Var } from '../var/index.ts';

export interface RegimeRiskSlice {
  dimension: 'REGIME' | 'SESSION' | 'VOLATILITY';
  label: string;
  tradesCount: number;
  netTotalPnl: number;
  expectancy: number;
  winRatePct: number;
  profitFactor: number | null;
  maxDrawdownPct: number | null;
  var95Loss: number | null;
}

export interface RegimeRiskMetricsResult {
  totalTrades: number;
  verifiedRegimeCoveragePct: number;
  byRegime: RegimeRiskSlice[];
  bySession: RegimeRiskSlice[];
  byVolatilityBucket: RegimeRiskSlice[];
  worstRegimeLabel: string | null;
}

function buildSlices(
  trades: NormalizedTradeRecord[],
  dimension: 'REGIME' | 'SESSION' | 'VOLATILITY',
  selector: (t: NormalizedTradeRecord) => string,
  initialEquity: number
): RegimeRiskSlice[] {
  const groups = new Map<string, NormalizedTradeRecord[]>();
  for (const t of trades) {
    const label = selector(t) || 'UNKNOWN';
    const arr = groups.get(label) || [];
    arr.push(t);
    groups.set(label, arr);
  }

  return Array.from(groups.entries()).map(([label, items]) => {
    const pnls = items.map((i) => i.netPnl);
    const wins = pnls.filter((p) => p > 0);
    const losses = pnls.filter((p) => p < 0);
    const lossAbs = Math.abs(losses.reduce((a, b) => a + b, 0));
    const pf = lossAbs > 0 ? wins.reduce((a, b) => a + b, 0) / lossAbs : null;
    const eqCurve = [initialEquity];
    let eq = initialEquity;
    for (const p of pnls) {
      eq += p;
      eqCurve.push(eq);
    }
    const dd = runEngine006Drawdown(eqCurve);
    const v = runEngine011Var(pnls, { confidenceLevel: 0.95, capitalBase: initialEquity });

    return {
      dimension,
      label,
      tradesCount: items.length,
      netTotalPnl: roundTo(pnls.reduce((a, b) => a + b, 0), 2),
      expectancy: roundTo(decimalMean(pnls)!, 4),
      winRatePct: roundTo((wins.length / items.length) * 100, 2),
      profitFactor: pf !== null ? roundTo(pf, 4) : null,
      maxDrawdownPct: dd.metrics.maxDrawdownPct,
      var95Loss: v.metrics.primaryHistoricalVarLoss,
    };
  });
}

export function runEngine024RegimeRisk(
  trades: NormalizedTradeRecord[],
  options: { initialEquity?: number } = {}
): EngineOutputEnvelope<RegimeRiskMetricsResult> {
  const n = trades.length;
  const initEq = options.initialEquity ?? 10_000;
  const warnings: string[] = [];
  const edgeCases: string[] = [];
  const blockingReasons: string[] = [];

  if (n === 0) {
    blockingReasons.push('EMPTY_DATASET');
    edgeCases.push('EMPTY_DATASET');
    return buildEngineEnvelope({
      engineId: 'ENGINE_024',
      engineCode: 'ENG-024',
      engineName: 'Market Regime & Volatility Risk Breakdown Engine',
      status: 'BLOCKED',
      unit: 'Stratified Table',
      dataBasis: 'NET',
      sampleSize: 0,
      formulaDescription: 'Stratified Expectancy, PF, MaxDD%, VaR95 across verified regime/session/volatility labels',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        totalTrades: 0,
        verifiedRegimeCoveragePct: 0,
        byRegime: [],
        bySession: [],
        byVolatilityBucket: [],
        worstRegimeLabel: null,
      },
    });
  }

  const knownCount = trades.filter((t) => Boolean(t.regimeTag && t.regimeTag !== 'UNKNOWN')).length;
  const coverage = (knownCount / n) * 100;
  if (coverage < 100) {
    warnings.push(
      `${roundTo(100 - coverage, 1)}% of trades lack verified EMP-010/EMP-009 regime metadata and are explicitly labeled UNKNOWN (never fabricated).`
    );
  }

  const byRegime = buildSlices(trades, 'REGIME', (t) => t.regimeTag || 'UNKNOWN', initEq);
  const bySession = buildSlices(trades, 'SESSION', (t) => t.sessionTag || 'UNKNOWN', initEq);
  const byVolatilityBucket = buildSlices(
    trades,
    'VOLATILITY',
    (t) => t.volatilityBucket || 'UNKNOWN',
    initEq
  );

  const worstRegime = [...byRegime].sort((a, b) => a.expectancy - b.expectancy)[0]?.label ?? null;

  return buildEngineEnvelope({
    engineId: 'ENGINE_024',
    engineCode: 'ENG-024',
    engineName: 'Market Regime & Volatility Risk Breakdown Engine',
    status: 'CALCULATED',
    unit: 'Stratified Table',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription: 'Stratified risk attribution strictly preserving UNKNOWN when tags absent',
    assumptions: [
      {
        key: 'UPSTREAM_REGIME_PROVENANCE',
        description: 'Regime labels come strictly from verified EMP-010/EMP-009 records or input tags.',
        satisfied: true,
        impactIfViolated: 'Unverified synthetic regime claims.',
      },
    ],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      totalTrades: n,
      verifiedRegimeCoveragePct: roundTo(coverage, 2),
      byRegime,
      bySession,
      byVolatilityBucket,
      worstRegimeLabel: worstRegime,
    },
  });
}
