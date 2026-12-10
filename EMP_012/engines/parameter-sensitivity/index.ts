/**
 * ENGINE 018 – Parameter Sensitivity & Cliff-Risk Engine
 * Measures plateau stability vs sharp isolated peak fragility across parameter neighborhoods.
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import { decimalMean, roundTo, sampleStdDev } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface ParameterPoint {
  paramLabel: string;
  expectancy: number;
  profitFactor?: number | null;
  maxDrawdownPct?: number | null;
}

export interface ParameterSensitivityMetricsResult {
  gridCount: number;
  bestPoint: ParameterPoint | null;
  plateauStabilityFraction: number | null;
  neighborMeanRetentionRatio: number | null;
  cliffDropPctMax: number | null;
  fragilePeakDetected: boolean;
  points: Array<ParameterPoint & { relativeToBestPct: number }>;
}

export function runEngine018ParameterSensitivity(
  gridPoints: ParameterPoint[]
): EngineOutputEnvelope<ParameterSensitivityMetricsResult> {
  const n = gridPoints.length;
  const warnings: string[] = [];
  const edgeCases: string[] = [];
  const blockingReasons: string[] = [];

  if (n < 3) {
    blockingReasons.push(n === 0 ? 'NO_PARAMETER_GRID_SUPPLIED' : 'MINIMUM_3_NEIGHBOR_POINTS_REQUIRED');
    edgeCases.push(n === 0 ? 'EMPTY_GRID' : 'UNDER_3_POINTS');
    return buildEngineEnvelope({
      engineId: 'ENGINE_018',
      engineCode: 'ENG-018',
      engineName: 'Parameter Sensitivity & Cliff-Risk Engine',
      status: 'BLOCKED',
      unit: 'Plateau Score [0,1]',
      dataBasis: 'NET',
      sampleSize: n,
      formulaDescription: 'PlateauFraction = count(E_i >= 0.7 * E_best) / N; CliffDrop = max(|E_{i+1}-E_i|)/|E_best|',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        gridCount: n,
        bestPoint: null,
        plateauStabilityFraction: null,
        neighborMeanRetentionRatio: null,
        cliffDropPctMax: null,
        fragilePeakDetected: false,
        points: [],
      },
    });
  }

  const best = [...gridPoints].sort((a, b) => b.expectancy - a.expectancy)[0];
  const exps = gridPoints.map((p) => p.expectancy);
  const meanExp = decimalMean(exps)!;
  const sdExp = sampleStdDev(exps, 1) ?? 0;

  let plateauCount = 0;
  if (best.expectancy > 0) {
    plateauCount = gridPoints.filter((p) => p.expectancy >= 0.65 * best.expectancy).length;
  } else {
    plateauCount = gridPoints.filter((p) => p.expectancy > 0).length;
  }
  const plateauFraction = plateauCount / n;
  const retention = best.expectancy > 0 ? meanExp / best.expectancy : null;

  let maxStepDrop = 0;
  for (let i = 1; i < n; i++) {
    const drop = Math.abs(gridPoints[i].expectancy - gridPoints[i - 1].expectancy);
    if (drop > maxStepDrop) maxStepDrop = drop;
  }
  const cliffDropPctMax =
    best.expectancy > 0 ? (maxStepDrop / best.expectancy) * 100 : null;

  const fragilePeak =
    plateauFraction < 0.4 ||
    (cliffDropPctMax !== null && cliffDropPctMax > 65) ||
    (best.expectancy > 0 && sdExp > Math.abs(meanExp) * 1.5);

  if (fragilePeak) {
    warnings.push(
      'Sharp parameter cliff detected: optimal point lies on an isolated spike rather than a stable plateau.'
    );
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_018',
    engineCode: 'ENG-018',
    engineName: 'Parameter Sensitivity & Cliff-Risk Engine',
    status: 'CALCULATED',
    unit: 'Plateau Score [0,1]',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription: 'PlateauFraction = count(E >= 0.65 * E_best) / N; CliffDropMax% = max|ΔE|/E_best*100',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      gridCount: n,
      bestPoint: best,
      plateauStabilityFraction: roundTo(plateauFraction, 4),
      neighborMeanRetentionRatio: retention !== null ? roundTo(retention, 4) : null,
      cliffDropPctMax: cliffDropPctMax !== null ? roundTo(cliffDropPctMax, 2) : null,
      fragilePeakDetected: fragilePeak,
      points: gridPoints.map((p) => ({
        ...p,
        relativeToBestPct:
          best.expectancy !== 0 ? roundTo((p.expectancy / Math.abs(best.expectancy)) * 100, 2) : 0,
      })),
    },
  });
}
