import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CANONICAL_RESEARCH_CODE_VERSION,
  STRICT_GOVERNANCE_THRESHOLDS,
} from '../canonicalResearchContract.ts';
import { isDukascopyArchiveAvailable, DUKASCOPY_SOURCE_ID, getDukascopyFileSha256 } from '../dukascopyArchiveAdapter.ts';
import { getRuntimeComputeProfile } from '../../utils/runtimeProfile.ts';
import { runBoundedResearchCycle } from '../strategicResearchOrchestrator.ts';
import {
  EXTERNAL_RESEARCH_AUTHORITY,
  EXTERNAL_RESEARCH_CONTRACT_TYPE,
  assertIsolatedExternalExecutionEnv,
  buildExternalResearchResultEnvelope,
  scanSerializedTextForSecretLeaks,
  validateBoundedExternalParameters,
  verifyExternalResearchResult,
  type CycleSummaryLike,
} from '../externalResearchComputeContract.ts';

function buildSampleSummary(timeframe: 'H1' | 'M15' | 'H4' = 'H1'): CycleSummaryLike {
  return {
    cycleId: 'RCY-TEST-EXT-001',
    codeVersion: CANONICAL_RESEARCH_CODE_VERSION,
    timeframe,
    dataSource: DUKASCOPY_SOURCE_ID,
    archiveSha256: getDukascopyFileSha256(timeframe),
    barsInSample: 24_000,
    barsEmbargo: 168,
    barsOutOfSample: 11_000,
    strictlyNonOverlappingSplit: true,
    hypothesesGenerated: 3,
    experimentsRun: 3,
    cacheHits: 0,
    preliminaryRejected: 1,
    fullValidationsRun: 2,
    strictGatesPassed: 0,
    rejectionRatePct: 100,
    topRejectionReason: 'OOS_NET_PROFIT_NOT_POSITIVE',
    totalDurationMs: 1250,
    memoryTelemetry: { peakRssMb: 192.4 },
    outcomes: [
      {
        hypothesisId: 'HQ-TEST-001',
        experimentId: 'EXP-6Y-TEST-001',
        strategyCode: 'STRAT-DONCHIAN-01',
        family: 'DONCHIAN_EMA_TREND',
        configHash: 'a'.repeat(64),
        status: 'VALIDATION_FAILED',
        isTrades: 85,
        isProfitFactor: 1.09,
        oosTrades: 44,
        oosProfitFactor: 0.94,
        oosNetProfit: -112.5,
        dsr: 0.41,
        dsrMethod: 'BAILEY_LOPEZ_DE_PRADO_DSR',
        pbo: 0.62,
        pboMethod: 'BAILEY_CSCV_8_BLOCK',
        bhFdrQ: 0.38,
        bonferroniP: 0.72,
        bootstrapCiLow: -12.4,
        mcDd95Pct: 7.1,
        walkForward: '1/3',
        walkForwardMethod: 'ROLLING_WF_WITH_EMBARGO',
        failureReasons: ['OOS_NET_PROFIT_NOT_POSITIVE'],
      },
    ],
  };
}

describe('External Research Compute Contract & Governance Boundaries', () => {
  it('builds deterministic SHA-256 sealed result envelope and passes Render verification', () => {
    const summary = buildSampleSummary('H1');
    const envelope = buildExternalResearchResultEnvelope(summary, {
      executionMode: 'GITHUB_ACTIONS_ISOLATED_RUNNER',
      jobId: 'GHA-123456-1',
      sourceCommitSha: 'abcdef1234567890',
      workflowRunId: '123456',
      executedAtUtc: '2026-12-30T12:00:00.000Z',
      researchParameters: {
        batchSize: 3,
        seed: 42,
        mcPaths: 500,
        bootstrapIterations: 500,
        fastScreenBeforeFullValidation: true,
        useCache: false,
      },
    });

    expect(envelope.contractType).toBe(EXTERNAL_RESEARCH_CONTRACT_TYPE);
    expect(envelope.authority).toBe(EXTERNAL_RESEARCH_AUTHORITY);

    const verification = verifyExternalResearchResult(envelope, {
      requireMatchingCodeVersion: true,
      requireLocalDatasetVerification: true,
    });
    expect(verification.valid).toBe(true);
    expect(verification.approvalGranted).toBe(false);
    expect(verification.hashVerified).toBe(true);
    expect(verification.datasetVerified).toBe(true);
    expect(verification.datasetSha256Match).toBe(true);
    expect(verification.thresholdsVerified).toBe(true);
    expect(verification.secretScanClean).toBe(true);
    expect(verification.errors).toEqual([]);
  });

  it('rejects tampered metrics, authority escalation, weakened thresholds, and secret leaks', () => {
    const envelope = buildExternalResearchResultEnvelope(buildSampleSummary('H1'), {
      executionMode: 'LOCAL_ISOLATED_SANDBOX',
      jobId: 'EXT-TAMPER-1',
      sourceCommitSha: 'deadbeef',
      executedAtUtc: '2026-12-30T12:00:00.000Z',
      researchParameters: {
        batchSize: 3,
        seed: 42,
        mcPaths: 500,
        bootstrapIterations: 500,
        fastScreenBeforeFullValidation: true,
        useCache: false,
      },
    });

    // 1) Tampered financial metric invalidates SHA-256
    const tamperedMetric = structuredClone(envelope);
    tamperedMetric.outcomes[0].oosNetProfit = 99999;
    const vTampered = verifyExternalResearchResult(tamperedMetric);
    expect(vTampered.valid).toBe(false);
    expect(vTampered.hashVerified).toBe(false);
    expect(vTampered.errors.some((e) => e.startsWith('RESULT_SHA256_MISMATCH'))).toBe(true);

    // 2) Weakened governance threshold rejected even if re-signed
    const weakened = structuredClone(envelope) as unknown as Record<string, unknown>;
    weakened.governanceThresholdsSnapshot = { ...STRICT_GOVERNANCE_THRESHOLDS, minDsr: 0.2 };
    weakened.authority = 'CEO_AUTO_APPROVED';
    const vWeakened = verifyExternalResearchResult(weakened);
    expect(vWeakened.valid).toBe(false);
    expect(vWeakened.thresholdsVerified).toBe(false);
    expect(vWeakened.errors.some((e) => e.startsWith('FORBIDDEN_AUTHORITY_ESCALATION'))).toBe(true);
    expect(vWeakened.errors).toContain('GOVERNANCE_THRESHOLDS_MODIFIED_OR_WEAKENED');

    // 3) Secret / PII pattern scan detects leaks
    const leaks = scanSerializedTextForSecretLeaks(
      JSON.stringify({ url: 'postgresql://user:supersecret@db.internal:5432/prod', key: 'AIzaSy' + 'A'.repeat(33) })
    );
    expect(leaks).toContain('POSTGRES_URI_CREDENTIALS');
    expect(leaks).toContain('GOOGLE_API_KEY');
  });

  it('enforces lifted platform bounds and strict temp-DB isolation guards', () => {
    const validLarge = validateBoundedExternalParameters({
      timeframe: 'M5',
      batchSize: 24,
      seed: 42,
      mcPaths: 5000,
      bootstrapIterations: 5000,
    });
    expect(validLarge.timeframe).toBe('M5');
    expect(validLarge.batchSize).toBe(24);
    expect(validLarge.mcPaths).toBe(5000);

    expect(() =>
      validateBoundedExternalParameters({
        timeframe: 'M1',
        batchSize: 3,
        seed: 42,
        mcPaths: 500,
        bootstrapIterations: 500,
      })
    ).toThrow(/INVALID_EXTERNAL_TIMEFRAME/);

    expect(() =>
      validateBoundedExternalParameters({
        timeframe: 'H1',
        batchSize: 200,
        seed: 42,
        mcPaths: 500,
        bootstrapIterations: 500,
      })
    ).toThrow(/INVALID_EXTERNAL_BATCH_SIZE/);

    const badEnv = assertIsolatedExternalExecutionEnv(
      {
        SUPREME_GOLD_DB_PATH: path.resolve(process.cwd(), 'data', 'supreme_gold.db'),
        OFFLINE_BUILD_MODE: 'false',
        DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      } as unknown as NodeJS.ProcessEnv,
      process.cwd()
    );
    expect(badEnv.ok).toBe(false);
    expect(badEnv.errors).toContain('PRODUCTION_DB_FORBIDDEN: External runner cannot write inside repository data/ directory.');
    expect(badEnv.errors).toContain('OFFLINE_BUILD_MODE_REQUIRED: External runner must execute with OFFLINE_BUILD_MODE=true.');
    expect(badEnv.errors).toContain('DATABASE_URL_FORBIDDEN: External runner must not receive production PostgreSQL credentials.');

    const goodEnv = assertIsolatedExternalExecutionEnv(
      {
        SUPREME_GOLD_DB_PATH: path.join(os.tmpdir(), 'gha_isolated_test.db'),
        OFFLINE_BUILD_MODE: 'true',
      } as unknown as NodeJS.ProcessEnv,
      process.cwd()
    );
    expect(goodEnv.ok).toBe(true);
    expect(goodEnv.errors).toEqual([]);
  });

  it('enforces security & unlocked capacity in .github/workflows/external-research-compute.yml', () => {
    const workflowPath = path.resolve(process.cwd(), '.github', 'workflows', 'external-research-compute.yml');
    expect(fs.existsSync(workflowPath)).toBe(true);
    const yaml = fs.readFileSync(workflowPath, 'utf8');

    expect(yaml).toContain('workflow_dispatch:');
    expect(yaml).toContain('contents: read');
    expect(yaml).not.toMatch(/contents:\s*write/i);
    expect(yaml).not.toMatch(/secrets\./i);
    expect(yaml).toContain('OFFLINE_BUILD_MODE: "true"');
    expect(yaml).toContain('NODE_OPTIONS: "--max-old-space-size=12288"');
    expect(yaml).not.toContain('MAX_RESEARCH_RSS_MB: "2048"');
    expect(yaml).toContain('timeout-minutes: 350');
    expect(yaml).toContain('matrix:');
    expect(yaml).toContain('retention-days: 14');

    // Every action reference must be pinned to a 40-char commit SHA
    const usesMatches = [...yaml.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
    expect(usesMatches.length).toBeGreaterThanOrEqual(4);
    for (const ref of usesMatches) {
      expect(ref).toMatch(/@[a-f0-9]{40}$/i);
    }
  });

  it('exposes adaptive runtime profile and produces bit-for-bit identical results between multi-core workers and single-thread execution', async () => {
    const profile = getRuntimeComputeProfile();
    expect(profile.cpuCount).toBeGreaterThanOrEqual(1);
    expect(profile.effectiveMemoryMb).toBeGreaterThanOrEqual(256);
    if (!profile.isMemoryConstrained512) {
      expect(profile.maxResearchRssMb).toBeGreaterThan(440);
      expect(profile.recommendedSqliteCacheKb).toBeGreaterThan(4000);
    }

    if (!isDukascopyArchiveAvailable('H1')) return;

    const single = await runBoundedResearchCycle({
      timeframe: 'H1',
      batchSize: 4,
      useCache: false,
      fastScreenBeforeFullValidation: false,
      mcPaths: 300,
      bootstrapIterations: 300,
      seed: 101,
      workerThreads: 1,
      triggerSource: 'TEST_PARITY_SINGLE',
    });

    const parallel = await runBoundedResearchCycle({
      timeframe: 'H1',
      batchSize: 4,
      useCache: false,
      fastScreenBeforeFullValidation: false,
      mcPaths: 300,
      bootstrapIterations: 300,
      seed: 101,
      workerThreads: 2,
      triggerSource: 'TEST_PARITY_PARALLEL',
    });

    expect(parallel.memoryTelemetry.workersUsed).toBe(2);
    expect(parallel.outcomes.length).toBe(single.outcomes.length);
    for (let i = 0; i < single.outcomes.length; i++) {
      const s = single.outcomes[i] as Record<string, unknown>;
      const p = parallel.outcomes[i] as Record<string, unknown>;
      expect(p.configHash).toBe(s.configHash);
      expect(p.oosTrades).toBe(s.oosTrades);
      expect(p.oosNetProfit).toBe(s.oosNetProfit);
      expect(p.dsr).toBe(s.dsr);
      expect(p.pbo).toBe(s.pbo);
      expect(p.bhFdrQ).toBe(s.bhFdrQ);
      expect(p.mcDd95Pct).toBe(s.mcDd95Pct);
    }
  }, 45000);
});
