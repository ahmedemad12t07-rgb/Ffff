/**
 * ENGINE 013 – Extreme Tail Risk & Stress Shock Engine
 * Hill tail index, empirical POT exceedance severity, sigma-event outliers,
 * and XAUUSD gap/slippage stress shocks.
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import { quantileLinear, roundTo, sampleStdDev } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface StressShockScenario {
  scenarioId: string;
  label: string;
  shockDescription: string;
  projectedTotalPnl: number;
  projectedFinalCapital: number;
  projectedCapitalLossPct: number;
  breaches30PctCeiling: boolean;
}

export interface ExtremeTailMetricsResult {
  sampleSize: number;
  worstSingleLoss: number | null;
  worstSingleLossInSigmas: number | null;
  tail99Loss: number | null;
  hillTailIndexAlpha: number | null;
  tailHeavinessClassification: 'LIGHT_OR_GAUSSIAN' | 'MODERATE_FAT_TAIL' | 'HEAVY_POWER_TAIL' | 'UNKNOWN';
  eventsBeyond3SigmaCount: number;
  potExceedanceThreshold: number | null;
  potMeanExcessAboveThreshold: number | null;
  stressScenarios: StressShockScenario[];
}

export function runEngine013TailRisk(
  returns: number[],
  options: { initialCapital?: number } = {}
): EngineOutputEnvelope<ExtremeTailMetricsResult> {
  const n = returns.length;
  const initialCap = options.initialCapital ?? 10_000;
  const edgeCases: string[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  if (n === 0) {
    blockingReasons.push('EMPTY_SERIES');
    edgeCases.push('EMPTY_DATASET');
    return buildEngineEnvelope({
      engineId: 'ENGINE_013',
      engineCode: 'ENG-013',
      engineName: 'Extreme Tail Risk & Stress Shock Engine',
      status: 'BLOCKED',
      unit: 'Tail Index / USC / %',
      dataBasis: 'NET',
      sampleSize: 0,
      formulaDescription: 'Hill Alpha = 1 / ((1/k) Σ ln(X_{(i)} / X_{(k+1)}))',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        sampleSize: 0,
        worstSingleLoss: null,
        worstSingleLossInSigmas: null,
        tail99Loss: null,
        hillTailIndexAlpha: null,
        tailHeavinessClassification: 'UNKNOWN',
        eventsBeyond3SigmaCount: 0,
        potExceedanceThreshold: null,
        potMeanExcessAboveThreshold: null,
        stressScenarios: [],
      },
    });
  }

  const losses = returns.map((r) => -r);
  const posLosses = losses.filter((l) => l > 0).sort((a, b) => b - a);
  const worstLoss = posLosses.length > 0 ? posLosses[0] : 0;
  const sd = sampleStdDev(returns, 1);
  const worstInSigmas = sd !== null && sd > 0 ? worstLoss / sd : null;
  const tail99 = quantileLinear(losses, 0.99);

  // Hill Estimator requires sufficient positive tail observations
  let hillAlpha: number | null = null;
  let classification: ExtremeTailMetricsResult['tailHeavinessClassification'] = 'UNKNOWN';
  if (posLosses.length >= 10) {
    const k = Math.max(3, Math.floor(posLosses.length * 0.2));
    const u = posLosses[k];
    if (u > 0) {
      let logSum = 0;
      for (let i = 0; i < k; i++) {
        logSum += Math.log(posLosses[i] / u);
      }
      if (logSum > 0) {
        hillAlpha = k / logSum;
        if (hillAlpha < 2.5) classification = 'HEAVY_POWER_TAIL';
        else if (hillAlpha < 4.5) classification = 'MODERATE_FAT_TAIL';
        else classification = 'LIGHT_OR_GAUSSIAN';
      }
    }
  } else {
    warnings.push('Fewer than 10 positive loss records; Hill tail index marked UNKNOWN (null).');
  }

  const meanRet = returns.reduce((a, b) => a + b, 0) / n;
  const beyond3Sigma =
    sd !== null && sd > 0 ? returns.filter((r) => r < meanRet - 3 * sd).length : 0;

  const potThreshold = posLosses.length >= 5 ? quantileLinear(posLosses, 0.85) : null;
  let potMeanExcess: number | null = null;
  if (potThreshold !== null) {
    const exc = posLosses.filter((l) => l > potThreshold).map((l) => l - potThreshold);
    if (exc.length > 0) {
      potMeanExcess = exc.reduce((a, b) => a + b, 0) / exc.length;
    }
  }

  const baseSum = returns.reduce((a, b) => a + b, 0);
  const avgAbsLoss = posLosses.length > 0 ? posLosses.reduce((a, b) => a + b, 0) / posLosses.length : 0;

  const stressDefinitions: Array<{ id: string; label: string; desc: string; extraLossTotal: number }> = [
    {
      id: 'STRESS_SLIPPAGE_2X',
      label: '2x Spread & Slippage Shock',
      desc: 'Adds 15% of average loss magnitude per trade across sample',
      extraLossTotal: n * avgAbsLoss * 0.15,
    },
    {
      id: 'STRESS_XAUUSD_FLASH_GAP',
      label: 'XAUUSD Flash Liquidity Gap (3x Worst Loss)',
      desc: 'Injects 3 consecutive worst historical tail losses',
      extraLossTotal: worstLoss * 3,
    },
    {
      id: 'STRESS_VOL_CLUSTER_5',
      label: '5-Trade Consecutive Tail Cluster',
      desc: 'Injects 5 consecutive P95/worst losses',
      extraLossTotal: (tail99 ?? worstLoss) * 5,
    },
  ];

  const stressScenarios: StressShockScenario[] = stressDefinitions.map((sc) => {
    const projPnl = baseSum - sc.extraLossTotal;
    const projCap = initialCap + projPnl;
    const lossPct = initialCap > 0 ? Math.max(0, ((initialCap - projCap) / initialCap) * 100) : 100;
    return {
      scenarioId: sc.id,
      label: sc.label,
      shockDescription: sc.desc,
      projectedTotalPnl: roundTo(projPnl, 2),
      projectedFinalCapital: roundTo(projCap, 2),
      projectedCapitalLossPct: roundTo(lossPct, 2),
      breaches30PctCeiling: lossPct >= 30,
    };
  });

  return buildEngineEnvelope({
    engineId: 'ENGINE_013',
    engineCode: 'ENG-013',
    engineName: 'Extreme Tail Risk & Stress Shock Engine',
    status: 'CALCULATED',
    unit: 'Tail Index / USC / %',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      'Hill α = k / Σ_{i=1..k} ln(L_{(i)}/L_{(k+1)}); POT Excess = E[L - u | L > u]; Deterministic Stress Shocks',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      sampleSize: n,
      worstSingleLoss: roundTo(worstLoss, 4),
      worstSingleLossInSigmas: worstInSigmas !== null ? roundTo(worstInSigmas, 4) : null,
      tail99Loss: tail99 !== null ? roundTo(Math.max(0, tail99), 4) : null,
      hillTailIndexAlpha: hillAlpha !== null ? roundTo(hillAlpha, 4) : null,
      tailHeavinessClassification: classification,
      eventsBeyond3SigmaCount: beyond3Sigma,
      potExceedanceThreshold: potThreshold !== null ? roundTo(potThreshold, 4) : null,
      potMeanExcessAboveThreshold: potMeanExcess !== null ? roundTo(potMeanExcess, 4) : null,
      stressScenarios,
    },
  });
}
