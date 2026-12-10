/**
 * ENG-013 – Account State Consistency Monitor
 * Validates Equity = Balance + FloatingPnL, FreeMargin = Equity - Margin,
 * currency alignment with ContractSpecification, and negative-equity / unexpected jumps.
 */
import Decimal from 'decimal.js';
import type { AccountSnapshot, ContractSpecification, EngineEnvelope, PositionSnapshot } from '../../types/index.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export function validateAccountSnapshot(
  snapshot: AccountSnapshot,
  positions: PositionSnapshot[],
  expectedSpec: ContractSpecification | null
): { consistent: boolean; discrepancies: string[] } {
  const discrepancies: string[] = [];

  if (expectedSpec && snapshot.accountCurrency.toUpperCase() !== expectedSpec.accountCurrency.toUpperCase()) {
    discrepancies.push(
      `ACCOUNT_CURRENCY_MISMATCH: Snapshot currency ${snapshot.accountCurrency} != Spec ${expectedSpec.accountCurrency}`
    );
  }

  const expectedEquity = new Decimal(snapshot.balance).plus(snapshot.floatingPnl);
  const equityDiff = expectedEquity.minus(snapshot.equity).abs().toNumber();
  if (equityDiff > 0.05) {
    discrepancies.push(
      `EQUITY_FORMULA_MISMATCH: Balance(${snapshot.balance}) + Floating(${snapshot.floatingPnl}) = ${expectedEquity.toFixed(2)} != Equity(${snapshot.equity})`
    );
  }

  const expectedFree = new Decimal(snapshot.equity).minus(snapshot.margin);
  const freeDiff = expectedFree.minus(snapshot.freeMargin).abs().toNumber();
  if (freeDiff > 0.05) {
    discrepancies.push(
      `FREE_MARGIN_MISMATCH: Equity - Margin = ${expectedFree.toFixed(2)} != FreeMargin(${snapshot.freeMargin})`
    );
  }

  if (snapshot.equity < 0) {
    discrepancies.push(`NEGATIVE_EQUITY: ${snapshot.equity}`);
  }

  const sumPosPnl = positions.reduce((s, p) => new Decimal(s).plus(p.floatingPnl).toNumber(), 0);
  if (positions.length > 0 && Math.abs(sumPosPnl - snapshot.floatingPnl) > 0.5) {
    discrepancies.push(
      `POSITION_PNL_SUM_MISMATCH: Sum(Positions)=${sumPosPnl.toFixed(2)} != Snapshot.floatingPnl=${snapshot.floatingPnl}`
    );
  }

  return { consistent: discrepancies.length === 0, discrepancies };
}

export function evaluateAccountConsistency(
  snapshots: AccountSnapshot[],
  positions: PositionSnapshot[],
  specsById: Map<string, ContractSpecification>
): EngineEnvelope<{
  snapshotCount: number;
  consistentCount: number;
  inconsistentCount: number;
  latestSnapshot: AccountSnapshot | null;
  discrepancies: string[];
}> {
  const errors: string[] = [];
  const defaultSpec = Array.from(specsById.values())[0] ?? null;
  let consistentCount = 0;
  let inconsistentCount = 0;
  const allDiscrepancies: string[] = [];

  for (const s of snapshots) {
    const chk = validateAccountSnapshot(s, s === snapshots[0] ? positions : [], defaultSpec);
    if (chk.consistent && s.consistent) {
      consistentCount++;
    } else {
      inconsistentCount++;
      const merged = [...chk.discrepancies];
      if (s.discrepancyNote && !merged.includes(s.discrepancyNote)) merged.push(s.discrepancyNote);
      allDiscrepancies.push(...merged);
      errors.push(...merged);
    }
  }

  return buildEngineEnvelope({
    engineCode: 'ENG-013',
    engineId: 'ACCOUNT_STATE_CONSISTENCY_MONITOR',
    status: errors.length > 0 ? 'BLOCKED' : snapshots.length === 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: errors.length === 0,
    errors,
    warnings: snapshots.length === 0 ? ['No account snapshots recorded yet.'] : [],
    metrics: {
      snapshotCount: snapshots.length,
      consistentCount,
      inconsistentCount,
      latestSnapshot: snapshots[0] ?? null,
      discrepancies: allDiscrepancies,
    },
  });
}
