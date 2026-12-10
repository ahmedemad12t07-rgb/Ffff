/**
 * ENGINE 019 – Overfitting Risk Detection Engine
 * Aggregates IS-OOS decay, complexity degrees-of-freedom ratio,
 * parameter fragility, and top-trade luck concentration into a [0, 100] risk score.
 */
import type { EngineOutputEnvelope, NormalizedTradeRecord } from '../../types/index.ts';
import { roundTo } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';
import { runEngine016OutOfSample } from '../out-of-sample/index.ts';

export interface OverfittingMetricsResult {
  sampleSize: number;
  parameterCountDeclared: number;
  tradesPerParameterRatio: number;
  isOosExpectancyDecayPct: number | null;
  top3TradesProfitConcentrationPct: number | null;
  overfittingRiskScore: number;
  riskClassification: 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';
  flags: string[];
}

export function runEngine019Overfitting(
  trades: NormalizedTradeRecord[],
  options: { parameterCount?: number; plateauFraction?: number | null } = {}
): EngineOutputEnvelope<OverfittingMetricsResult> {
  const n = trades.length;
  const paramCount = Math.max(1, options.parameterCount ?? 4);
  const warnings: string[] = [];
  const edgeCases: string[] = [];
  const blockingReasons: string[] = [];

  if (n < 10) {
    blockingReasons.push('INSUFFICIENT_SAMPLE_FOR_OVERFITTING_AUDIT_MIN_10');
    edgeCases.push('TOO_FEW_TRADES');
    return buildEngineEnvelope({
      engineId: 'ENGINE_019',
      engineCode: 'ENG-019',
      engineName: 'Overfitting Risk Detection Engine',
      status: 'BLOCKED',
      unit: 'Risk Score [0,100]',
      dataBasis: 'NET',
      sampleSize: n,
      formulaDescription: 'Composite score: IS-OOS decay + Complexity penalty + Concentration + Parameter plateau penalty',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        sampleSize: n,
        parameterCountDeclared: paramCount,
        tradesPerParameterRatio: roundTo(n / paramCount, 2),
        isOosExpectancyDecayPct: null,
        top3TradesProfitConcentrationPct: null,
        overfittingRiskScore: 100,
        riskClassification: 'CRITICAL',
        flags: ['BLOCKED_INSUFFICIENT_SAMPLE'],
      },
    });
  }

  const oos = runEngine016OutOfSample(trades);
  const decayPct = oos.metrics.expectancyDecayPct;
  const tradesPerParam = n / paramCount;

  const netSum = trades.reduce((a, t) => a + t.netPnl, 0);
  const sortedDesc = [...trades].map((t) => t.netPnl).sort((a, b) => b - a);
  const top3Sum = sortedDesc.slice(0, Math.min(3, n)).reduce((a, b) => a + Math.max(0, b), 0);
  const concentrationPct = netSum > 0 ? Math.min(100, (top3Sum / netSum) * 100) : null;

  let score = 0;
  const flags: string[] = [];

  // 1. Complexity penalty (0..30)
  if (tradesPerParam < 15) {
    score += 30;
    flags.push(`Low trades-per-parameter ratio (${roundTo(tradesPerParam, 1)} < 15).`);
  } else if (tradesPerParam < 30) {
    score += 15;
    flags.push(`Moderate trades-per-parameter ratio (${roundTo(tradesPerParam, 1)} < 30).`);
  }

  // 2. IS -> OOS decay penalty (0..35)
  if (decayPct !== null) {
    if (decayPct > 60 || (oos.metrics.outOfSample.netExpectancy ?? 0) <= 0) {
      score += 35;
      flags.push(`Severe IS-to-OOS degradation (${roundTo(decayPct, 1)}%).`);
    } else if (decayPct > 30) {
      score += 20;
      flags.push(`Elevated IS-to-OOS degradation (${roundTo(decayPct, 1)}%).`);
    } else if (decayPct > 15) {
      score += 8;
    }
  }

  // 3. Top-3 profit concentration (0..20)
  if (concentrationPct !== null) {
    if (concentrationPct > 65) {
      score += 20;
      flags.push(`Extreme outlier dependency: top 3 trades account for ${roundTo(concentrationPct, 1)}% of profit.`);
    } else if (concentrationPct > 40) {
      score += 10;
    }
  }

  // 4. Parameter sensitivity penalty (0..15)
  if (options.plateauFraction !== undefined && options.plateauFraction !== null) {
    if (options.plateauFraction < 0.4) {
      score += 15;
      flags.push(`Narrow parameter plateau (${roundTo(options.plateauFraction * 100, 1)}% < 40%).`);
    } else if (options.plateauFraction < 0.65) {
      score += 7;
    }
  }

  const finalScore = Math.min(100, Math.round(score));
  const classification: OverfittingMetricsResult['riskClassification'] =
    finalScore >= 70 ? 'CRITICAL' : finalScore >= 45 ? 'HIGH' : finalScore >= 20 ? 'MODERATE' : 'LOW';

  if (classification === 'HIGH' || classification === 'CRITICAL') {
    warnings.push(`Overfitting Risk classified as ${classification} (score=${finalScore}/100).`);
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_019',
    engineCode: 'ENG-019',
    engineName: 'Overfitting Risk Detection Engine',
    status: 'CALCULATED',
    unit: 'Risk Score [0,100]',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      'Composite [0..100]: Complexity(30) + IS/OOS Decay(35) + Top3 Concentration(20) + Plateau Cliff(15)',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      sampleSize: n,
      parameterCountDeclared: paramCount,
      tradesPerParameterRatio: roundTo(tradesPerParam, 2),
      isOosExpectancyDecayPct: decayPct,
      top3TradesProfitConcentrationPct: concentrationPct !== null ? roundTo(concentrationPct, 2) : null,
      overfittingRiskScore: finalScore,
      riskClassification: classification,
      flags,
    },
  });
}
