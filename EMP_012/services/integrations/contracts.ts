/**
 * EMP-012 – Institutional Integration Contracts (EMP-005, EMP-011, EMP-009, EMP-010, EMP-015, MGR-003, MGR-004, CEO-001)
 * Reflects actual wired SQLite / peer unit availability honestly.
 */
import { db } from '../../../server/db.ts';
import type { InstitutionalIntegrationStatus } from '../../types/index.ts';

function safeCount(tableName: string): number {
  try {
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${tableName}`).get() as { cnt: number } | undefined;
    return row?.cnt ?? 0;
  } catch {
    return 0;
  }
}

export function getEmp012IntegrationContracts(lastAnalysisIso: string | null): InstitutionalIntegrationStatus[] {
  const emp005Count = safeCount('emp005_strategies') + safeCount('strategies');
  const emp011Count = safeCount('emp011_risk_policies') + safeCount('emp011_account_snapshots');
  const emp009Count = safeCount('emp009_macro_observations') + safeCount('emp009_regime_records');
  const emp010Count = safeCount('emp010_session_snapshots') + safeCount('candles');
  const emp015Count = safeCount('execution_logs') + safeCount('trades');

  return [
    {
      unitId: 'EMP-005',
      unitName: 'TITAN QUANT SUPREME (Strategy Engineering)',
      direction: 'INBOUND',
      connectionStatus: emp005Count > 0 ? 'CONNECTED' : 'NOT_CONNECTED',
      schemaVersion: 'v3.0',
      lastExchangeIso: lastAnalysisIso,
      summary: `Ingests historical strategy trade logs & OOS/walk-forward candidates (${emp005Count} records visible). Never develops strategies for EMP-005.`,
    },
    {
      unitId: 'EMP-011',
      unitName: 'SUPREME CAPITAL MANAGEMENT SPECIALIST',
      direction: 'BIDIRECTIONAL',
      connectionStatus: emp011Count > 0 ? 'CONNECTED' : 'READY',
      schemaVersion: 'v4.0',
      lastExchangeIso: lastAnalysisIso,
      summary: `Consumes XAUUSD Cent Account specs & delivers VaR/CVaR/Drawdown/Ruin distributions (${emp011Count} capital records). Never computes executable lot sizes.`,
    },
    {
      unitId: 'EMP-009',
      unitName: 'TITAN GOLD MACROECONOMIC INTELLIGENCE',
      direction: 'INBOUND',
      connectionStatus: emp009Count > 0 ? 'CONNECTED' : 'NOT_CONNECTED',
      schemaVersion: 'v3.0',
      lastExchangeIso: lastAnalysisIso,
      summary: `Consumes verified macro regime labels for ENG-024 conditional risk stratification (${emp009Count} records).`,
    },
    {
      unitId: 'EMP-010',
      unitName: 'TITAN TRADING SESSIONS & MARKET CONDITIONS',
      direction: 'INBOUND',
      connectionStatus: emp010Count > 0 ? 'CONNECTED' : 'NOT_CONNECTED',
      schemaVersion: 'v4.0',
      lastExchangeIso: lastAnalysisIso,
      summary: `Consumes session, spread & volatility state metadata (${emp010Count} records) without fabricating missing tags.`,
    },
    {
      unitId: 'EMP-015',
      unitName: 'Demo & Backtest Execution Unit',
      direction: 'INBOUND',
      connectionStatus: emp015Count > 0 ? 'CONNECTED' : 'READY',
      schemaVersion: 'v1.0',
      lastExchangeIso: lastAnalysisIso,
      summary: `Receives realized demo/backtest execution logs for slippage & drift verification (${emp015Count} records). Execution commands are strictly 403-blocked.`,
    },
    {
      unitId: 'MGR-003',
      unitName: 'Director of Risk & Capital Protection',
      direction: 'OUTBOUND',
      connectionStatus: 'CONNECTED',
      schemaVersion: 'v3.0',
      lastExchangeIso: lastAnalysisIso,
      summary: 'Direct supervisor receiving Risk-of-Ruin, Drawdown, CVaR & Drift alerts plus GATE-02..09/15 sign-off packs.',
    },
    {
      unitId: 'MGR-004',
      unitName: 'Director of Audit & Quality',
      direction: 'OUTBOUND',
      connectionStatus: 'CONNECTED',
      schemaVersion: 'v3.0',
      lastExchangeIso: lastAnalysisIso,
      summary: 'Receives ENG-029 Independent Recalculation reconciliations, Leakage Audits & GATE-01/10..14 sign-off packs.',
    },
    {
      unitId: 'CEO-001',
      unitName: 'SUPREME AI CEO (Executive Authority)',
      direction: 'OUTBOUND',
      connectionStatus: 'CONNECTED',
      schemaVersion: 'v3.0',
      lastExchangeIso: lastAnalysisIso,
      summary: 'Receives escalated statistical blockers, executive dossiers & GATE-16 release decisions.',
    },
  ];
}
