import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import * as offlineMode from '../../../server/offlineMode.ts';
import { registerEmp009Routes } from '../../src/api/registerEmp009Routes.ts';
import { dispatchEmp009PeerContracts } from '../../src/integrations/contracts.ts';
import { listEmp009Adapters, probeEmp009Adapter, assertSafeAdapterUrl } from '../../src/adapters/macroAdapters.ts';
import { generateEmp009InstitutionalReport, renderEmp009ReportPdf } from '../../src/reporting/reportService.ts';
import { submitIndependentReviewDecision } from '../../src/core/acceptanceRunner.ts';
import { runAndPersistResearchExperiment } from '../../src/research/quantitativeLab.ts';

describe('EMP-009 Integration Suite: Adapters Offline Guard, Contracts, PDF Reporting, Governance & Express Mount', () => {
  beforeEach(() => {
    vi.spyOn(offlineMode, 'isOfflineBuildMode').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps all 10 adapters honestly NOT_CONNECTED under OFFLINE_BUILD_MODE and blocks SSRF hosts', async () => {
    const adapters = listEmp009Adapters();
    expect(adapters.length).toBe(10);
    expect(adapters.some((a) => a.connectionStatus === 'CONNECTED')).toBe(false);

    const probe = await probeEmp009Adapter('SRC-FRED', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(probe.outcome).toBe('OFFLINE_BLOCKED');
    expect(probe.connectionStatus).not.toBe('CONNECTED');

    expect(() => assertSafeAdapterUrl('http://api.stlouisfed.org/fred')).toThrow(/SSRF_GUARD_REJECTED/);
    expect(() => assertSafeAdapterUrl('https://evil.example.com/steal')).toThrow(/SSRF_GUARD_REJECTED/);
  });

  it('REPAIR-005: dispatches peer integration contracts respecting built vs unbuilt modules', () => {
    const contracts = dispatchEmp009PeerContracts('VITEST-RUNNER', 'SYSTEM_ADMIN', '2026-03-28T00:00:00Z');
    const emp008 = contracts.find((c) => c.peerId === 'EMP-008')!;
    const mgr001 = contracts.find((c) => c.peerId === 'MGR-001')!;
    const emp010 = contracts.find((c) => c.peerId === 'EMP-010')!;
    const emp014 = contracts.find((c) => c.peerId === 'EMP-014')!;
    const emp015 = contracts.find((c) => c.peerId === 'EMP-015')!;
    expect(emp008.deliveryStatus).toBe('DELIVERED');
    expect(mgr001.deliveryStatus).toBe('DELIVERED');
    expect(emp010.deliveryStatus).toBe('DELIVERED');
    expect(emp014.deliveryStatus).toBe('DELIVERED');
    expect(emp015.deliveryStatus).toBe('DELIVERED');
  });

  it('generates real JSON report & binary %PDF-1.4 payload with no-trade disclaimer', async () => {
    const rep = await generateEmp009InstitutionalReport(
      { reportType: 'EXECUTIVE_MACRO_BRIEF', asOfIso: '2026-03-28T00:00:00Z' },
      'VITEST-RUNNER',
      'SYSTEM_ADMIN'
    );
    expect(rep.instrument).toBe('XAUUSD');
    expect(rep.noTradeAuthorityDisclaimer).toContain('NO-TRADE AUTHORITY');
    const pdfBuf = renderEmp009ReportPdf(rep);
    expect(pdfBuf.subarray(0, 8).toString('utf8')).toBe('%PDF-1.4');
    expect(pdfBuf.toString('utf8')).toContain('%%EOF');
  });

  it('blocks self-approval and blocks GATE-17 under OFFLINE_BUILD_MODE', () => {
    const exp = runAndPersistResearchExperiment(
      { hypothesis: 'Self approval separation test', indicatorIds: ['CPI_YOY'], nTrialsTested: 3 },
      'OWNER-USER-1',
      'EMP-009'
    );
    expect(() =>
      submitIndependentReviewDecision(
        { targetType: 'EXPERIMENT', targetId: exp.experimentId, decision: 'APPROVED', rationale: 'Attempt self approve' },
        'OWNER-USER-1',
        'MGR-004'
      )
    ).toThrow(/SELF_APPROVAL_FORBIDDEN/);

    expect(() =>
      submitIndependentReviewDecision(
        { targetType: 'GATE', targetId: 'GATE-17', decision: 'APPROVED', rationale: 'Approve live gate offline' },
        'INDEPENDENT-AUDITOR-2',
        'MGR-004'
      )
    ).toThrow(/GATE_17_BLOCKED/);
  });

  it('mounts all EMP-009 Express routes cleanly without collision', () => {
    const app = express();
    expect(() => registerEmp009Routes(app)).not.toThrow();
  });
});
