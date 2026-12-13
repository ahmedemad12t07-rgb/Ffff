import { describe, expect, it } from 'vitest';
import { runUnifiedEmp009RepairTestsAndGates } from '../../src/core/acceptanceRunner.ts';
import { db, ensureEmp009Database } from '../../src/database/db.ts';

describe('EMP-009 Full Acceptance Gate & Unified Ledger Verification', () => {
  it('passes REPAIR-001..005 and GATE-01..15 while honestly leaving 40 legacy IDs BLOCKED and GATE-16..17 NOT_RUN', () => {
    ensureEmp009Database();
    db.prepare(
      `UPDATE emp009_acceptance_gates SET status = 'NOT_RUN', approved_by = NULL WHERE gate_id IN ('GATE-16', 'GATE-17')`
    ).run();
    const res = runUnifiedEmp009RepairTestsAndGates('VITEST-ACCEPTANCE', 'SYSTEM_ADMIN');
    expect(res.repairTests.length).toBe(5);
    for (const r of res.repairTests) {
      expect(r.status).toBe('PASS');
    }
    expect(res.legacyTestsSummary.totalUnifiedRegistry).toBe(45);
    expect(res.legacyTestsSummary.blockedMissingDefinitions).toBe(40);
    expect(res.reportCheckOk).toBe(true);

    const gates = res.gates as Array<{ gate_id: string; status: string }>;
    expect(gates.length).toBe(17);
    for (let i = 1; i <= 15; i++) {
      const g = gates.find((x) => x.gate_id === `GATE-${String(i).padStart(2, '0')}`);
      expect(g?.status).toBe('PASS');
    }
    const g16 = gates.find((x) => x.gate_id === 'GATE-16');
    const g17 = gates.find((x) => x.gate_id === 'GATE-17');
    expect(g16?.status).toBe('NOT_RUN');
    expect(g17?.status).toBe('NOT_RUN');
  });
});
