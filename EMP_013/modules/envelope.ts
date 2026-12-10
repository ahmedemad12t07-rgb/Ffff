import type { EngineEnvelope } from '../types/index.ts';
import { sha256Hex } from '../utils/decimal.ts';

export function buildEngineEnvelope<T>(params: {
  engineCode: string;
  engineId: string;
  status: EngineEnvelope<T>['status'];
  validationPassed: boolean;
  errors?: string[];
  warnings?: string[];
  metrics: T;
}): EngineEnvelope<T> {
  const computedAtUtc = new Date().toISOString();
  return {
    engineCode: params.engineCode,
    engineId: params.engineId,
    status: params.status,
    computedAtUtc,
    validationPassed: params.validationPassed,
    errors: params.errors ?? [],
    warnings: params.warnings ?? [],
    metrics: params.metrics,
    evidenceHash: sha256Hex({
      engineCode: params.engineCode,
      engineId: params.engineId,
      status: params.status,
      metrics: params.metrics,
      computedAtUtc,
    }),
  };
}
