/**
 * EMP-012 – Standard Engine Envelope Builder
 */
import type {
  CalculationStatus,
  EngineAssumption,
  EngineOutputEnvelope,
} from '../types/index.ts';
import { sha256Hex } from '../utils/math.ts';

export interface BuildEnvelopeInput<T> {
  engineId: string;
  engineCode: string;
  engineName: string;
  status: CalculationStatus;
  unit: string;
  precisionDecimals?: number;
  dataBasis: 'NET' | 'GROSS' | 'BOTH' | 'NA';
  sampleSize: number;
  formulaDescription: string;
  assumptions: EngineAssumption[];
  edgeCasesTriggered: string[];
  warnings: string[];
  blockingReasons: string[];
  metrics: T;
  seed?: number;
}

export function buildEngineEnvelope<T>(input: BuildEnvelopeInput<T>): EngineOutputEnvelope<T> {
  const computedAtIso = new Date().toISOString();
  const reproducibilityHash = sha256Hex({
    engineId: input.engineId,
    status: input.status,
    sampleSize: input.sampleSize,
    dataBasis: input.dataBasis,
    seed: input.seed ?? null,
    metrics: input.metrics,
  });

  return {
    engineId: input.engineId,
    engineCode: input.engineCode,
    engineName: input.engineName,
    status: input.status,
    unit: input.unit,
    precisionDecimals: input.precisionDecimals ?? 6,
    dataBasis: input.dataBasis,
    sampleSize: input.sampleSize,
    formulaDescription: input.formulaDescription,
    assumptions: input.assumptions,
    edgeCasesTriggered: input.edgeCasesTriggered,
    warnings: input.warnings,
    blockingReasons: input.blockingReasons,
    reproducibilityHash,
    computedAtIso,
    metrics: input.metrics,
  };
}
