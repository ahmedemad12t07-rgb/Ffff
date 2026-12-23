import { describe, expect, it } from 'vitest';
import { runAll40Emp007Tests } from './emp007TestRunner.ts';
import { verifyEmp007AuditChain } from '../backend/db.ts';

describe('EMP-007 Executable 40-Test Verification Suite', () => {
  it('executes all 40 tests (T01..T40) and passes 100%', async () => {
    const summary = await runAll40Emp007Tests('VITEST_OWNER', 'SUPER ADMIN');
    expect(summary.total).toBe(40);
    expect(summary.failed).toBe(0);
    expect(summary.passed).toBe(40);
    expect(summary.allPassed).toBe(true);
    expect(verifyEmp007AuditChain().valid).toBe(true);
  }, 25_000);
});
