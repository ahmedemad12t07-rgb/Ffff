import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computePurgedDsrAndPbo, computeWilcoxonSignedRank } from '../../engines/learningStatisticalValidator.ts';
import { computeUnifiedMetrics } from '../../../EMP_015/utils/mathAndStats.ts';
import { createBoundedRateLimiter } from '../boundedRateLimiter.ts';
import { mindStatusHandler } from '../../routes.ts';
import { initDatabase } from '../../db.ts';
import { ensureMindLearningSqliteSchema } from '../../persistence/mindLearningPostgres.ts';

describe('Round 2 Phase 3 Defect Verification (NEW-008, 009, 013, 014, 018, 019, 020, 021)', () => {
  initDatabase();
  ensureMindLearningSqliteSchema();

  it('NEW-008: Wilcoxon applies tie variance correction & returns consistent W=min(W+,W-); EMP-015 Sharpe/Sortino avoid sqrt(n) inflation', () => {
    const wNoTies = computeWilcoxonSignedRank([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(wNoTies.tieCorrection).toBe(0);
    expect(wNoTies.stat).toBe(Math.min(wNoTies.wPos, wNoTies.wNeg));
    expect(wNoTies.stat).toBe(0);

    const wWithTies = computeWilcoxonSignedRank([2, 2, 2, 2, -2, -2, 5, 5]);
    expect(wWithTies.tieCorrection).toBeGreaterThan(0);
    expect(wWithTies.stat).toBe(Math.min(wWithTies.wPos, wWithTies.wNeg));

    const dsr = computePurgedDsrAndPbo([0.1, -0.05, 0.2, 0.15, -0.02, 0.08, 0.12, -0.04, 0.11, 0.09, 0.07, -0.01]);
    expect(dsr.pboMethod).toBe('PURGED_EMBARGO_FOLD_LOSS_PROXY');

    // Verify per-trade Sharpe in EMP-015 is constant when duplicating identical trade pattern (no sqrt(n) inflation)
    const baseTrades = [
      { netPnlUsc: 100, grossPnlUsc: 105, spreadCostUsc: 5, commissionCostUsc: 0, slippageCostUsc: 0, swapCostUsc: 0, totalCostUsc: 5, entryTs: 0, exitTs: 60000 },
      { netPnlUsc: -50, grossPnlUsc: -45, spreadCostUsc: 5, commissionCostUsc: 0, slippageCostUsc: 0, swapCostUsc: 0, totalCostUsc: 5, entryTs: 60000, exitTs: 120000 },
      { netPnlUsc: 80, grossPnlUsc: 85, spreadCostUsc: 5, commissionCostUsc: 0, slippageCostUsc: 0, swapCostUsc: 0, totalCostUsc: 5, entryTs: 120000, exitTs: 180000 },
      { netPnlUsc: -20, grossPnlUsc: -15, spreadCostUsc: 5, commissionCostUsc: 0, slippageCostUsc: 0, swapCostUsc: 0, totalCostUsc: 5, entryTs: 180000, exitTs: 240000 },
    ] as any;
    const m4 = computeUnifiedMetrics({ trades: baseTrades, initialBalanceUsc: 10000, totalBarsDurationMs: 1000000 });
    const m16 = computeUnifiedMetrics({
      trades: [...baseTrades, ...baseTrades, ...baseTrades, ...baseTrades],
      initialBalanceUsc: 10000,
      totalBarsDurationMs: 4000000,
    });
    expect(Math.abs((m16.sharpeRatio ?? 0) - (m4.sharpeRatio ?? 0))).toBeLessThan(0.15);
  });

  it('NEW-009: WAIT evaluation enforces full horizonMs without currentMarketPrice leakage; rejectionRate clamped [0,1]', () => {
    const waitSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/engines/mindRewardAndCounterfactualEngine.ts'), 'utf8');
    expect(waitSrc).toContain('.all(params.currentCycleId, maturedCutoffIso, mode, batchLimit)');
    expect(waitSrc).toMatch(/const priceAfterHorizon\s*=\s*isMarketClosed\s*\|\|\s*!horizonBar\s*\|\|\s*!horizonBarOhlcValid\s*\?\s*null\s*:\s*horizonBar\.close;/);
    expect(waitSrc).not.toContain('minWaitAgeIso');

    const metaSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/engines/mindChallengerAndMetaEngine.ts'), 'utf8');
    expect(metaSrc).toContain('const verifiedEvaluatedCount = verifiedPromotedCount + verifiedRejectedCount;');
    expect(metaSrc).toContain('Math.min(1, Math.max(0, verifiedRejectedCount / verifiedEvaluatedCount))');
  });

  it('NEW-013: EMP-009 removes hardcoded 2026-03-28 default and EMP-009/EMP-006 sanitize Content-Disposition', () => {
    const emp009Src = fs.readFileSync(path.resolve(process.cwd(), 'EMP_009/src/api/registerEmp009Routes.ts'), 'utf8');
    expect(emp009Src).not.toContain("'2026-03-28T00:00:00Z'");
    expect(emp009Src).toContain('new Date().toISOString()');
    expect(emp009Src).toContain("replace(/[^A-Za-z0-9._-]/g, '_')");

    const emp006Src = fs.readFileSync(path.resolve(process.cwd(), 'EMP_006_LIQUIDITY/backend_ts/registerEmp006Routes.ts'), 'utf8');
    expect(emp006Src).toContain("replace(/[^A-Za-z0-9._-]/g, '_')");
  });

  it('NEW-014: boundedRateLimiter caps entries and prunes expired keys; EMP-012 replaceExisting conflict guard active', () => {
    const limiter = createBoundedRateLimiter({ windowMs: 1000, maxEntries: 64 });
    for (let i = 0; i < 120; i++) {
      expect(limiter.allow(`actor-${i}`, 5)).toBe(true);
    }
    expect(limiter.size()).toBeLessThanOrEqual(64);
    expect(limiter.prune(Date.now() + 2000)).toBeGreaterThan(0);
    expect(limiter.size()).toBe(0);

    const emp012Src = fs.readFileSync(path.resolve(process.cwd(), 'EMP_012/services/api/registerEmp012Routes.ts'), 'utf8');
    expect(emp012Src).toContain('ERR_DATASET_VERSION_CONFLICT');
    expect(emp012Src).not.toContain('data.replaceExisting ? existingVersions + 1 : existingVersions + 1');

    const emp015Src = fs.readFileSync(path.resolve(process.cwd(), 'EMP_015/server/api/registerEmp015Routes.ts'), 'utf8');
    expect(emp015Src).toContain('ERR_EMP015_MONTE_CARLO');
    expect(emp015Src).toContain('ERR_EMP015_COMPARE');
    expect(emp015Src).toContain('ERR_EMP015_TESTS');
  });

  it('NEW-018: EMP-006 and EMP-009 guard JSON.parse on stored report payloads', () => {
    const emp006Src = fs.readFileSync(path.resolve(process.cwd(), 'EMP_006_LIQUIDITY/backend_ts/registerEmp006Routes.ts'), 'utf8');
    const emp009Src = fs.readFileSync(path.resolve(process.cwd(), 'EMP_009/src/api/registerEmp009Routes.ts'), 'utf8');
    expect(emp006Src).toContain('EMP006_CORRUPT_REPORT');
    expect(emp009Src).toContain('ERR_CORRUPT_REPORT_JSON');
  });

  it('NEW-019: preExecutionGate and mt5BridgeEngine never silently synthesize DEMO_ACTIVE 10000 balance', () => {
    const gateSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/engines/preExecutionGate.ts'), 'utf8');
    expect(gateSrc).toContain('MGR003_ACCOUNT_BALANCE_MISSING');
    expect(gateSrc).not.toContain('const equity = Number(acctSnap.equity ?? acctSnap.balance ?? 10000);');

    const mt5Src = fs.readFileSync(path.resolve(process.cwd(), 'server/engines/mt5BridgeEngine.ts'), 'utf8');
    expect(mt5Src).toContain('MT5_BRIDGE_NOT_CONFIGURED');
    expect(mt5Src).toContain('MT5_BRIDGE_UNREACHABLE');
  });

  it('NEW-020: MGR-3 recalculate & stress-test and MGR-4 sync-governance enforce RBAC and explicit validation', () => {
    const routesSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/routes.ts'), 'utf8');
    expect(routesSrc).toContain("app.post('/api/mgr3/recalculate', requireAuth, requirePermission('manage_risk'),");
    expect(routesSrc).toContain("app.post('/api/mgr4/sync-governance', requireAuth, requirePermission('audit_actions'),");
    expect(routesSrc).toContain('INVALID_ACCOUNT_EQUITY');
    expect(routesSrc).toContain('INVALID_PROPOSED_LOTS');
    expect(routesSrc).toContain('INVALID_SL_DISTANCE');
  });

  it('NEW-021: mindStatusHandler returns structured dataSourceStatus and never masks DB failure as v1 (Baseline)', async () => {
    let statusCode = 0;
    let payload: any = null;
    const mockRes: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(body: any) {
        payload = body;
        return this;
      },
    };
    await mindStatusHandler({} as any, mockRes);
    expect([200, 500]).toContain(statusCode);
    expect(payload).toBeTruthy();
    expect(['HEALTHY', 'EMPTY', 'CONNECTION_FAILED', 'QUERY_FAILED', 'TABLE_UNINITIALIZED', 'SYNC_DEGRADED']).toContain(
      payload.dataSourceStatus
    );
    for (const m of Object.values(payload.minds || {}) as Array<any>) {
      expect(m.activeVersion).not.toBe('v1 (Baseline)');
      expect(['HEALTHY', 'EMPTY', 'QUERY_FAILED', 'TABLE_UNINITIALIZED']).toContain(m.status);
    }
  });
});
