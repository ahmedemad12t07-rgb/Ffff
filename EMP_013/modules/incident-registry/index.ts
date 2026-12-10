/**
 * ENG-015 – Execution Incident Registry
 * Classifies, counts, and audits execution integrity incidents & escalation states.
 */
import type { EngineEnvelope, ExecutionIncident } from '../../types/index.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export function evaluateIncidentRegistry(incidents: ExecutionIncident[]): EngineEnvelope<{
  totalIncidents: number;
  openCount: number;
  criticalOpenCount: number;
  escalatedCount: number;
  resolvedCount: number;
  avgResolutionSec: number | null;
}> {
  const openIncidents = incidents.filter((i) => i.status !== 'RESOLVED');
  const criticalOpen = openIncidents.filter((i) => i.severity === 'CRITICAL');
  const escalated = incidents.filter((i) => i.status === 'ESCALATED' || i.escalatedTo !== null);
  const resolved = incidents.filter((i) => i.status === 'RESOLVED' && i.resolvedAtUtc);

  let avgResolutionSec: number | null = null;
  if (resolved.length > 0) {
    const totalSec = resolved.reduce((acc, i) => {
      const diff = (Date.parse(i.resolvedAtUtc!) - Date.parse(i.createdAtUtc)) / 1000;
      return acc + Math.max(0, diff);
    }, 0);
    avgResolutionSec = Math.round((totalSec / resolved.length) * 100) / 100;
  }

  const errors =
    criticalOpen.length > 0
      ? [`${criticalOpen.length} CRITICAL open execution incident(s) require resolution.`]
      : [];
  const warnings =
    openIncidents.length > 0 && criticalOpen.length === 0
      ? [`${openIncidents.length} non-critical incident(s) currently open.`]
      : [];

  return buildEngineEnvelope({
    engineCode: 'ENG-015',
    engineId: 'EXECUTION_INCIDENT_REGISTRY',
    status: errors.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: criticalOpen.length === 0,
    errors,
    warnings,
    metrics: {
      totalIncidents: incidents.length,
      openCount: openIncidents.length,
      criticalOpenCount: criticalOpen.length,
      escalatedCount: escalated.length,
      resolvedCount: resolved.length,
      avgResolutionSec,
    },
  });
}
