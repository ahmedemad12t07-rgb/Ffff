import { describe, expect, it } from 'vitest';
import { consensusCreateSchema } from '../../src/validation/schemas.ts';
import { computeAndPersistSurprise } from '../../src/engines/engine-016/index.ts';
import { computeAndPersistMacroRegime } from '../../src/engines/engine-017/index.ts';
import { runAndPersistTransmissionStudy } from '../../src/engines/engine-019/index.ts';
import { createEngineContext } from '../../src/engines/engineHelpers.ts';
import { computeHolmBonferroniThreshold, runAndPersistResearchExperiment } from '../../src/research/quantitativeLab.ts';
import { db } from '../../src/database/db.ts';

describe('EMP-009 Quantitative Suite: Surprise, Consensus Governance, Regime, Transmission & Research Lab', () => {
  it('REPAIR-002: rejects post-release consensus snapshot and computes SURPRISE = ACTUAL - CONSENSUS', () => {
    expect(() =>
      consensusCreateSchema.parse({
        eventId: 'EVT-UNIT-LEAK',
        indicatorId: 'NFP_CHANGE',
        consensusProvider: 'TEST_PROVIDER',
        consensusValue: 170,
        capturedAtIso: '2026-03-06T14:00:00Z',
        releaseAtIso: '2026-03-06T13:30:00Z',
      })
    ).toThrow(/CONSENSUS_LEAKAGE_REJECTED/);

    const srp = computeAndPersistSurprise(
      { eventId: 'EVT009-DEMO-NFP-202603', indicatorId: 'NFP_CHANGE', actualValue: 128 },
      'VITEST-RUNNER',
      'SYSTEM_ADMIN'
    );
    expect(srp.consensusValue).toBe(165);
    expect(srp.surpriseRaw).toBe(-37);
    expect(srp.classification).toBe('GOLD_SUPPORTIVE');
  });

  it('REPAIR-003: computes 7-pillar quantitative macro regime + sensitivity delta', () => {
    const ctx = createEngineContext('2026-03-28T00:00:00Z');
    const reg = computeAndPersistMacroRegime(
      { asOfIso: '2026-03-28T00:00:00Z' },
      ctx,
      'VITEST-RUNNER',
      'SYSTEM_ADMIN'
    );
    expect(Object.keys(reg.standardizedFeatures).length).toBe(7);
    expect(typeof reg.sensitivityDelta).toBe('number');
    expect(['REGIME_CLASSIFIED', 'MIXED_REGIME', 'UNKNOWN_REGIME', 'REGIME_TRANSITION', 'LOW_CONFIDENCE']).toContain(
      reg.regimeState
    );
  });

  it('REPAIR-004: computes 11-step causal transmission chain with concurrent controls & causation caveat', () => {
    const ctx = createEngineContext('2026-03-28T00:00:00Z');
    const trn = runAndPersistTransmissionStudy(
      { driverIndicatorId: 'TIPS_10Y_REAL', method: 'REGRESSION', windowMinutes: 240, asOfIso: '2026-03-28T00:00:00Z' },
      ctx,
      'VITEST-RUNNER',
      'SYSTEM_ADMIN'
    );
    expect(trn.causalChain11Steps.length).toBe(11);
    expect(trn.concurrentEvents.length).toBeGreaterThan(0);
    expect(trn.alternativeExplanations.length).toBeGreaterThan(0);
    expect(trn.caveats.some((c) => c.includes('CORRELATION_IS_NOT_CAUSATION'))).toBe(true);
  });

  it('applies Holm-Bonferroni correction and preserves rejected/inconclusive findings in DB', () => {
    const thr = computeHolmBonferroniThreshold(0.05, 10, 1);
    expect(thr).toBe(0.005);

    const exp = runAndPersistResearchExperiment(
      {
        hypothesis: 'Monthly CPI surprise momentum without sample threshold fails Holm-Bonferroni',
        indicatorIds: ['CPI_YOY'],
        oosSplitRatio: 0.3,
        nTrialsTested: 10,
        alpha: 0.05,
      },
      'VITEST-RUNNER',
      'SYSTEM_ADMIN'
    );
    expect(['REJECTED', 'INCONCLUSIVE', 'SUPPORTED']).toContain(exp.outcome);
    const stored = db
      .prepare(`SELECT experiment_id, outcome FROM emp009_research_experiments WHERE experiment_id = ?`)
      .get(exp.experimentId) as { experiment_id: string; outcome: string } | undefined;
    expect(stored?.experiment_id).toBe(exp.experimentId);
  });
});
