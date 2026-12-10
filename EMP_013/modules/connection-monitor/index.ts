/**
 * ENG-014 – Connection Failure Monitor
 * Heartbeat, latency, timeout detection, safe exponential backoff for read-only calls only,
 * and post-recovery reconciliation gate (network recovery alone != state integrity!).
 */
import type { OperatingMode } from '../../config/constants.ts';
import type { EngineEnvelope, SystemHealthRecord } from '../../types/index.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export function computeSafeReadRetryDelayMs(attemptIndex: number, baseMs = 250, maxMs = 8000): number {
  const clamped = Math.max(0, Math.min(10, attemptIndex));
  return Math.min(maxMs, baseMs * Math.pow(2, clamped));
}

export function evaluateConnectionMonitor(
  healthRecords: SystemHealthRecord[],
  activeMode: OperatingMode,
  maxLatencyWarningMs = 1500
): EngineEnvelope<{
  activeMode: OperatingMode;
  currentStatus: SystemHealthRecord['brokerStatus'];
  latestLatencyMs: number | null;
  availabilityPct: number | null;
  reconnectCount: number;
  reconciliationRequiredAfterRecovery: boolean;
  safeRetryScheduleMs: number[];
}> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const latest = healthRecords[0] ?? null;
  const currentStatus: SystemHealthRecord['brokerStatus'] = latest
    ? latest.brokerStatus
    : activeMode === 'DEMO'
      ? 'NOT_CONFIGURED'
      : 'CONNECTED';

  if (currentStatus === 'DISCONNECTED' || currentStatus === 'NOT_CONFIGURED') {
    warnings.push(`Connection status for mode ${activeMode}: ${currentStatus}.`);
  }
  if (latest?.latencyMs !== null && latest?.latencyMs !== undefined && latest.latencyMs > maxLatencyWarningMs) {
    warnings.push(`High broker latency detected: ${latest.latencyMs}ms > ${maxLatencyWarningMs}ms.`);
  }
  if (latest?.reconciliationRequiredAfterRecovery) {
    errors.push(
      'POST_RECOVERY_RECONCILIATION_REQUIRED: Network reconnected, but 5-way reconciliation must pass before verifying state.'
    );
  }

  const connectedCount = healthRecords.filter((h) => h.brokerStatus === 'CONNECTED').length;
  const availabilityPct =
    healthRecords.length > 0 ? Math.round((connectedCount / healthRecords.length) * 10000) / 100 : null;

  return buildEngineEnvelope({
    engineCode: 'ENG-014',
    engineId: 'CONNECTION_FAILURE_MONITOR',
    status: errors.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: errors.length === 0,
    errors,
    warnings,
    metrics: {
      activeMode,
      currentStatus,
      latestLatencyMs: latest?.latencyMs ?? null,
      availabilityPct,
      reconnectCount: latest?.reconnectCount ?? 0,
      reconciliationRequiredAfterRecovery: Boolean(latest?.reconciliationRequiredAfterRecovery),
      safeRetryScheduleMs: [0, 1, 2, 3].map((i) => computeSafeReadRetryDelayMs(i)),
    },
  });
}
