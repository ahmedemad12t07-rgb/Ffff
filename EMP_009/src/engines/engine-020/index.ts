/**
 * ENGINE-020 – Macroeconomic Audit & Intelligence Reporting
 * Audits data/source/timestamp integrity, consensus provenance, contradictions,
 * model versions, hash-chain integrity, and generates institutional governance checks.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { db, ensureEmp009Database, verifyEmp009AuditChain } from '../../database/db.ts';
import { buildEngineResult, getLatestPit, type EngineContext } from '../engineHelpers.ts';

export function runEngine020(ctx: EngineContext): EngineExecutionResult {
  ensureEmp009Database();

  const chain = verifyEmp009AuditChain();
  const sources = db.prepare(`SELECT source_id, connection_status FROM emp009_sources`).all() as Array<{
    source_id: string;
    connection_status: string;
  }>;
  const connectedCount = sources.filter((s) => s.connection_status === 'CONNECTED').length;

  const badConsensus = (
    db
      .prepare(`SELECT COUNT(*) as c FROM emp009_consensus_snapshots WHERE captured_at_iso >= release_at_iso`)
      .get() as { c: number }
  ).c;

  const badPit = (
    db
      .prepare(`SELECT COUNT(*) as c FROM emp009_macro_observations WHERE availability_timestamp < release_timestamp`)
      .get() as { c: number }
  ).c;

  const scenarioCount = (db.prepare(`SELECT COUNT(*) as c FROM emp009_scenario_records`).get() as { c: number }).c;

  const totalTests = (db.prepare(`SELECT COUNT(*) as c FROM emp009_test_registry`).get() as { c: number }).c;
  const unapprovedRegimes = (
    db.prepare(`SELECT COUNT(*) as c FROM emp009_regime_records WHERE approval_status = 'UNREVIEWED'`).get() as { c: number }
  ).c;

  const integrityPassed = chain.valid && badConsensus === 0 && badPit === 0;

  return buildEngineResult({
    engineId: 'ENGINE-020',
    engineName: 'Macroeconomic Audit & Intelligence Reporting',
    domain: 'GOVERNANCE_AUDIT_REPORTING',
    asOfIso: ctx.asOfIso,
    usedRows: [getLatestPit(ctx, 'XAUUSD_SPOT')],
    findings: [
      {
        classification: integrityPassed ? 'VALIDATED_FINDING' : 'UNCONFIRMED_INFORMATION',
        label: 'EMP-009 Integrity & Provenance Audit',
        value: `HashChain=${chain.valid ? 'VALID' : 'BROKEN'} (${chain.totalEntries} logs) | PIT Violations=${badPit} | Consensus Violations=${badConsensus}`,
        detail: `Sources Connected=${connectedCount}/10 | Scenarios=${scenarioCount}/11 | TestRegistry=${totalTests} | PendingRegimeReviews=${unapprovedRegimes}`,
      },
    ],
    metrics: {
      auditChainValid: chain.valid,
      auditEntries: chain.totalEntries,
      pitIntegrityViolations: badPit,
      consensusIntegrityViolations: badConsensus,
      connectedSourcesCount: connectedCount,
      totalRegisteredSources: sources.length,
      scenariosStoredCount: scenarioCount,
      testRegistryCount: totalTests,
      unapprovedRegimeRecords: unapprovedRegimes,
    },
    limitations: [
      'GATE 16 (Independent Audit) and GATE 17 (Final Operational Approval) remain BLOCKED/NOT_RUN until signed off independently.',
    ],
    summary: `Audit Chain=${chain.valid ? 'VALID' : 'INVALID'}, PIT Violations=${badPit}, Consensus Violations=${badConsensus}, Live Sources=${connectedCount}/10.`,
  });
}
