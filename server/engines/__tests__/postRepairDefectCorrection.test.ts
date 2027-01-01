import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-defect-fix-test-'));
const testDbPath = path.join(tmpDir, 'test_defect_fix.db');
process.env.SUPREME_GOLD_DB_PATH = testDbPath;
process.env.OFFLINE_BUILD_MODE = 'true';

import { db, getDatabaseFilePath } from '../../db.ts';
import {
  clearDukascopyArchiveCache,
  computeCausalMtfTrendDirsCompact,
  getDukascopyCacheTelemetry,
  loadCompactHigherTfCloses,
  loadDukascopyBidAskArchive,
} from '../dukascopyArchiveAdapter.ts';
import {
  CANONICAL_FAMILY_PARAM_SCHEMAS,
  InvalidStrategyParameterError,
  STRICT_GOVERNANCE_THRESHOLDS,
  calcWilderAdx,
  computeBenjaminiHochbergFdr,
  computeCscvPbo,
  computeDeflatedSharpeRatio,
  countRolloverNights,
  executeCanonicalResearchOn6YrArchive,
  normalCdf,
  normalInvCdf,
  runMovingBlockBootstrapCi,
  runMonteCarloDd,
  validateAndResolveFamilyParameters,
  type CanonicalResearchContract,
  type CanonicalStrategyFamily,
} from '../canonicalResearchContract.ts';
import {
  ensureStrategicOrchestratorTables,
  evaluateAndAutoSubmitEligibleStrategies,
  recordCeoSubmissionDecision,
} from '../strategicResearchOrchestrator.ts';

afterAll(() => {
  clearDukascopyArchiveCache();
  try {
    db.close();
  } catch {
    // ignore
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeBaseContract(
  family: CanonicalStrategyFamily,
  code: string,
  parameters: Record<string, number>,
  timeframe: 'H1' | 'M15' = 'H1',
  extra?: Partial<CanonicalResearchContract>
): CanonicalResearchContract {
  return {
    strategyId: `TEST-${code}-${timeframe}`,
    strategyCode: code,
    strategyVersion: '2.0.0',
    hypothesisId: `HYP-${code}-${timeframe}`,
    family,
    provenance: {
      ownerUnit: 'EMP-005',
      taskId: null,
      experimentId: null,
      createdAtUtc: '2026-12-30T00:00:00.000Z',
    },
    instrument: 'XAUUSD',
    timeframe,
    entryRules: [`${family} canonical rule test`],
    exitRules: ['Conservative SL-first intrabar check'],
    stopLossLogic: 'ATR stop',
    takeProfitLogic: 'R multiple',
    positionSizingAssumptions: { riskPerTradePct: 0.5, contractSizeOz: 100 },
    costModel: {
      bidAskTreatment: 'HISTORICAL_PER_BAR_BID_ASK',
      spreadPipsFallback: 2.2,
      commissionPerLotUsd: 7,
      slippagePerSideUsd: 0.05,
      swapPerNightUsd: 3.5,
    },
    executionTiming: 'NEXT_BAR_OPEN_CAUSAL',
    parameters,
    seed: 42,
    ...extra,
  };
}

describe('CHK-POST-REPAIR-VALIDATION-20261230 — Targeted Defect Correction & Independent Revalidation', () => {
  it('1. Exact Bailey & López de Prado (2014) DSR matches independent reference math within 1e-5 and refuses missing variance', () => {
    // Deterministic trade series with mild positive edge
    const pnls: number[] = [];
    for (let i = 0; i < 120; i++) {
      pnls.push(i % 5 === 0 ? -40 : i % 3 === 0 ? -12 : 34);
    }

    // Independent reference calculation (sample std, population/excess moments matching canonical raw Pearson kurtosis)
    const n = pnls.length;
    const mean = pnls.reduce((a, b) => a + b, 0) / n;
    const varSample = pnls.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
    const stdSample = Math.sqrt(varSample);
    const sr = mean / stdSample;
    const m2 = pnls.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
    const m3 = pnls.reduce((a, b) => a + (b - mean) ** 3, 0) / n;
    const m4 = pnls.reduce((a, b) => a + (b - mean) ** 4, 0) / n;
    const skew = m3 / Math.pow(m2, 1.5);
    const kurt = m4 / Math.pow(m2, 2);

    const trialSharpes = [sr, 0.05, -0.02, 0.12, 0.08, -0.04, 0.01, 0.09, -0.01];
    const tMean = trialSharpes.reduce((a, b) => a + b, 0) / trialSharpes.length;
    const trialVar = trialSharpes.reduce((a, b) => a + (b - tMean) ** 2, 0) / (trialSharpes.length - 1);
    const euler = 0.5772156649;
    const N = 9;
    const zStar = (1 - euler) * normalInvCdf(1 - 1 / N) + euler * normalInvCdf(1 - 1 / (N * Math.E));
    const sr0 = Math.sqrt(trialVar) * zStar;
    const srStd = Math.sqrt(Math.max(1e-12, (1 - skew * sr + ((kurt - 1) / 4) * sr * sr) / (n - 1)));
    const expectedDsr = normalCdf((sr - sr0) / srStd);

    const got = computeDeflatedSharpeRatio(pnls, { numTrials: N, trialSharpeRatios: trialSharpes, effectiveTrials: N });
    expect(got.method).toBe('BAILEY_LOPEZ_DE_PRADO_2014');
    expect(got.value).not.toBeNull();
    expect(Math.abs(got.value! - expectedDsr)).toBeLessThan(1e-5);
    expect(Math.abs(got.sr0Hurdle! - sr0)).toBeLessThan(1e-5);
    expect(got.returnFrequency).toBe('PER_TRADE');

    // Missing trial variance when N > 1 MUST NOT fabricate magic `* 0.15` proxy
    const missingVar = computeDeflatedSharpeRatio(pnls, { numTrials: 9 });
    expect(missingVar.method).toBe('SINGLE_TRIAL_PSR_NO_TRIAL_VAR');
    expect(missingVar.value).toBeNull();
    expect(missingVar.passed).toBe(false);
    expect(missingVar.psrZeroBenchmark).not.toBeNull();

    // Skewness sensitivity check: adding one massive negative tail outlier reduces DSR
    const negSkewed = [...pnls.slice(0, -1), -250];
    const gotNeg = computeDeflatedSharpeRatio(negSkewed, { numTrials: N, trialSharpeRatios: trialSharpes, effectiveTrials: N });
    expect(gotNeg.skewness!).toBeLessThan(got.skewness!);
    expect(gotNeg.value!).toBeLessThan(got.value!);
  });

  it('2. Genuine Benjamini–Hochberg (1995) step-up q-values differ from Bonferroni and enforce backward monotonicity', () => {
    const pVals = [0.01, 0.04, 0.03, 0.25, 0.02];
    const res = computeBenjaminiHochbergFdr(pVals);
    expect(res.length).toBe(5);
    // Sorted p: 0.01 (r=1 -> 0.05), 0.02 (r=2 -> 0.05), 0.03 (r=3 -> 0.05), 0.04 (r=4 -> 0.05), 0.25 (r=5 -> 0.25)
    expect(res[0].rank).toBe(1);
    expect(res[0].adjustedQ).toBeCloseTo(0.05, 6);
    expect(res[0].bonferroniComparison).toBeCloseTo(0.05, 6);
    expect(res[1].rank).toBe(4);
    expect(res[1].adjustedQ).toBeCloseTo(0.05, 6);
    expect(res[1].bonferroniComparison).toBeCloseTo(0.2, 6); // strictly larger than BH-FDR!
    expect(res[2].rank).toBe(3);
    expect(res[2].adjustedQ).toBeCloseTo(0.05, 6);
    expect(res[2].bonferroniComparison).toBeCloseTo(0.15, 6);
    expect(res[3].rank).toBe(5);
    expect(res[3].adjustedQ).toBeCloseTo(0.25, 6);
    expect(res[3].bonferroniComparison).toBeCloseTo(1.0, 6);
    expect(res[4].rank).toBe(2);
    expect(res[4].adjustedQ).toBeCloseTo(0.05, 6);
    expect(res[4].passed).toBe(true);
    expect(res[3].passed).toBe(false);
  });

  it('3. Circular moving-block bootstrap preserves AR(1) serial dependence vs IID bootstrap & is seed-reproducible', () => {
    // Generate strongly autocorrelated positive-drift AR(1) series
    const series: number[] = [];
    let x = 0;
    let s = 1234567;
    const rand = () => {
      s = (1664525 * s + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < 180; i++) {
      const z = (rand() + rand() + rand() + rand() - 2) * 1.5;
      x = 0.78 * x + 2.5 + z * 10;
      series.push(x);
    }

    const a = runMovingBlockBootstrapCi(series, 42, 1000);
    const b = runMovingBlockBootstrapCi(series, 42, 1000);
    expect(a.method).toBe('CIRCULAR_MOVING_BLOCK_BOOTSTRAP');
    expect(a.ciLow).toBe(b.ciLow);
    expect(a.ciHigh).toBe(b.ciHigh);
    expect(a.blockLength).toBeGreaterThanOrEqual(4);
    expect(a.lag1Autocorrelation!).toBeGreaterThan(0.5);
    const blockWidth = a.ciHigh! - a.ciLow!;
    const iidWidth = a.iidComparison!.ciHigh - a.iidComparison!.ciLow;
    expect(blockWidth).toBeGreaterThan(iidWidth * 1.2);
  });

  it('4. CSCV/PBO executes genuine 8-block / 70-split procedure and refuses single-trial proxy', () => {
    // Refuses < 2 trials
    const single = computeCscvPbo([[10, -5, 12, 8, -2, 6, 4, 9]], 8);
    expect(single.method).toBe('INSUFFICIENT_TRIALS_FOR_CSCV');
    expect(single.value).toBeNull();
    expect(single.passed).toBe(false);

    // Consistent winner across all 8 blocks => PBO == 0.0
    const consistent = computeCscvPbo([
      [20, 22, 18, 25, 21, 19, 23, 24],
      [-5, -2, -4, -1, -6, -3, -2, -4],
      [2, 1, 3, 2, 0, 1, 2, 1],
    ], 8);
    expect(consistent.method).toBe('BAILEY_CSCV_8_BLOCK_70_SPLITS');
    expect(consistent.splitsEvaluated).toBe(70);
    expect(consistent.value).toBe(0);
    expect(consistent.passed).toBe(true);

    // Perfectly anti-correlated overfit candidates => high PBO (>= 0.5)
    const overfit = computeCscvPbo([
      [50, 50, -50, -50, 50, 50, -50, -50],
      [-50, -50, 50, 50, -50, -50, 50, 50],
    ], 8);
    expect(overfit.splitsEvaluated).toBe(70);
    expect(overfit.value!).toBeGreaterThanOrEqual(0.5);
    expect(overfit.passed).toBe(false);
  });

  it('5. Monte Carlo distinguishes BOOTSTRAP_WITH_REPLACEMENT_FIXED_EQUITY vs PERMUTATION_WITHOUT_REPLACEMENT', () => {
    const pnls = [45, -30, 50, -25, -35, 60, 40, -20, 55, -30, -15, 35, 25, -40, 65, -20, 30, -25, 50, -10];
    const mc = runMonteCarloDd(pnls, 99, 800, 10_000);
    expect(mc.method).toBe('BOOTSTRAP_WITH_REPLACEMENT_FIXED_EQUITY');
    expect(mc.paths).toBe(800);
    expect(mc.dd95Pct).not.toBeNull();
    expect(mc.permutationComparison?.method).toBe('PERMUTATION_WITHOUT_REPLACEMENT');
    expect(mc.permutationComparison?.dd95Pct).not.toBeNull();
    // Deterministic seed check
    const mc2 = runMonteCarloDd(pnls, 99, 800, 10_000);
    expect(mc.dd95Pct).toBe(mc2.dd95Pct);
    expect(mc.permutationComparison?.dd95Pct).toBe(mc2.permutationComparison?.dd95Pct);
  });

  it('6. Rollover-aware triple-swap accounting excludes weekends and charges 3x on Wed->Thu UTC rollover', () => {
    // 2024-01-03 is Wednesday, 2024-01-04 is Thursday
    const wed22 = Date.parse('2024-01-03T22:00:00Z');
    const thu02 = Date.parse('2024-01-04T02:00:00Z');
    expect(countRolloverNights(wed22, thu02)).toBe(3); // Wednesday -> Thursday triple swap!

    // Monday 22:00 UTC -> Tuesday 02:00 UTC = 1 rollover night even though duration is 4h!
    const mon22 = Date.parse('2024-01-01T22:00:00Z');
    const tue02 = Date.parse('2024-01-02T02:00:00Z');
    expect(countRolloverNights(mon22, tue02)).toBe(1);

    // Same day intraday = 0 rollover nights
    expect(countRolloverNights(Date.parse('2024-01-02T08:00:00Z'), Date.parse('2024-01-02T20:00:00Z'))).toBe(0);

    // Friday 22:00 UTC -> Monday 02:00 UTC = 1 night (Friday rollover only; Sat/Sun excluded!)
    const fri22 = Date.parse('2024-01-05T22:00:00Z');
    const mon02 = Date.parse('2024-01-08T02:00:00Z');
    expect(countRolloverNights(fri22, mon02)).toBe(1);
  });

  it('7. Strict parameter schemas reject typos, out-of-range, NaN & invalid relations; mutations measurably change contract/results', () => {
    // Legacy mismatched keys MUST throw loudly — zero silent ignoring!
    expect(() => validateAndResolveFamilyParameters('DONCHIAN_EMA_TREND', { atrSlMult: 2.5 })).toThrow(InvalidStrategyParameterError);
    expect(() => validateAndResolveFamilyParameters('DONCHIAN_EMA_TREND', { emaPeriod: 50 })).toThrow(InvalidStrategyParameterError);
    expect(() => validateAndResolveFamilyParameters('ZSCORE_RSI_MEAN_REV', { zEntry: 2.0 })).toThrow(InvalidStrategyParameterError);
    expect(() => validateAndResolveFamilyParameters('ZSCORE_RSI_MEAN_REV', { rsiLow: 30, rsiHigh: 70 })).toThrow(InvalidStrategyParameterError);
    expect(() => validateAndResolveFamilyParameters('EMA_ADX_MTF_TREND', { fastMa: 30, slowMa: 20 })).toThrow(InvalidStrategyParameterError);
    expect(() => validateAndResolveFamilyParameters('DONCHIAN_EMA_TREND', { atrMultSl: Number.NaN })).toThrow(InvalidStrategyParameterError);
    expect(() => validateAndResolveFamilyParameters('DONCHIAN_EMA_TREND', { atrMultSl: 99 })).toThrow(InvalidStrategyParameterError);

    // Confirm all 13 canonical families exist and accept their canonical defaults cleanly
    const families = Object.keys(CANONICAL_FAMILY_PARAM_SCHEMAS) as CanonicalStrategyFamily[];
    expect(families.length).toBe(13);
    for (const fam of families) {
      const defaults: Record<string, number> = {};
      for (const spec of CANONICAL_FAMILY_PARAM_SCHEMAS[fam]) defaults[spec.key] = spec.defaultValue;
      const resolved = validateAndResolveFamilyParameters(fam, defaults);
      expect(resolved.defaultsUsed.length).toBe(0);
    }

    // Real mutation test on H1 archive: changing atrMultSl (1.5 -> 2.5) MUST change netProfitUsd & effectiveParameters
    const rSl1 = executeCanonicalResearchOn6YrArchive(
      makeBaseContract('SESSION_OPEN_BREAKOUT', 'SESB-001', { rangeBars: 8, openHourLondon: 7, openHourNy: 13, maxOpenMinute: 30, atrMultSl: 1.5, rrRatio: 2.0 }),
      { mcPaths: 100, bootstrapIterations: 100 }
    );
    const rSl2 = executeCanonicalResearchOn6YrArchive(
      makeBaseContract('SESSION_OPEN_BREAKOUT', 'SESB-001', { rangeBars: 8, openHourLondon: 7, openHourNy: 13, maxOpenMinute: 30, atrMultSl: 2.5, rrRatio: 2.0 }),
      { mcPaths: 100, bootstrapIterations: 100 }
    );
    expect(rSl1.contractHash).not.toBe(rSl2.contractHash);
    expect(rSl1.effectiveParameters.atrMultSl).toBe(1.5);
    expect(rSl2.effectiveParameters.atrMultSl).toBe(2.5);
    expect(rSl1.validation.oosMetrics.netProfitUsd).not.toBe(rSl2.validation.oosMetrics.netProfitUsd);

    // Verify genuine rolling Walk-Forward with embargo metadata
    expect(rSl1.validation.walkForward.method).toBe('ROLLING_WALK_FORWARD_TRAIN_OPT_WITH_EMBARGO');
    expect(rSl1.validation.walkForward.embargoBars).toBe(24);
    expect(rSl1.validation.walkForward.foldDetails.length).toBe(3);

    // Real Wilder ADX calculation & sensitivity on EMA_ADX_MTF_TREND
    const bars = loadDukascopyBidAskArchive('H1').bars.slice(-500);
    const adx = calcWilderAdx(bars, 14);
    const validAdx = adx.filter((v): v is number => v !== null);
    expect(validAdx.length).toBeGreaterThan(300);
    expect(validAdx.every((v) => v >= 0 && v <= 100)).toBe(true);

    const aLow = executeCanonicalResearchOn6YrArchive(
      makeBaseContract('EMA_ADX_MTF_TREND', 'QSTR-001', { fastMa: 12, slowMa: 26, adxMin: 12, atrMultSl: 1.6, rrRatio: 2.1 }),
      { mcPaths: 100, bootstrapIterations: 100 }
    );
    const aHigh = executeCanonicalResearchOn6YrArchive(
      makeBaseContract('EMA_ADX_MTF_TREND', 'QSTR-001', { fastMa: 12, slowMa: 26, adxMin: 35, atrMultSl: 1.6, rrRatio: 2.1 }),
      { mcPaths: 100, bootstrapIterations: 100 }
    );
    expect(aHigh.validation.oosMetrics.totalTrades).toBeLessThan(aLow.validation.oosMetrics.totalTrades);

    // Additional family parameter mutation checks: Z-score/RSI, Swing/Wick, Range/Expansion
    const z1 = executeCanonicalResearchOn6YrArchive(
      makeBaseContract('ZSCORE_RSI_MEAN_REV', 'QSTR-002', { bbPeriod: 20, zScoreEntry: 1.4, rsiMin: 38, rsiMax: 62, adxMax: 35, atrMultSl: 1.4, rrRatio: 1.8 }),
      { mcPaths: 50, bootstrapIterations: 50 }
    );
    const z2 = executeCanonicalResearchOn6YrArchive(
      makeBaseContract('ZSCORE_RSI_MEAN_REV', 'QSTR-002', { bbPeriod: 20, zScoreEntry: 2.4, rsiMin: 26, rsiMax: 74, adxMax: 22, atrMultSl: 1.4, rrRatio: 1.8 }),
      { mcPaths: 50, bootstrapIterations: 50 }
    );
    expect(z2.validation.oosMetrics.totalTrades).toBeLessThan(z1.validation.oosMetrics.totalTrades);

    const v1 = executeCanonicalResearchOn6YrArchive(
      makeBaseContract('VOLATILITY_EXPANSION_BREAKOUT', 'VOLX-001', { fastMa: 20, slowMa: 50, atrLookback: 10, rangeAtrMult: 1.2, expansionMult: 1.05, atrMultSl: 1.6, rrRatio: 2.3 }),
      { mcPaths: 50, bootstrapIterations: 50 }
    );
    const v2 = executeCanonicalResearchOn6YrArchive(
      makeBaseContract('VOLATILITY_EXPANSION_BREAKOUT', 'VOLX-001', { fastMa: 20, slowMa: 50, atrLookback: 25, rangeAtrMult: 2.2, expansionMult: 1.45, atrMultSl: 1.6, rrRatio: 2.3 }),
      { mcPaths: 50, bootstrapIterations: 50 }
    );
    expect(v2.validation.oosMetrics.totalTrades).toBeLessThan(v1.validation.oosMetrics.totalTrades);

    const lq1 = executeCanonicalResearchOn6YrArchive(
      makeBaseContract('LIQUIDITY_SWEEP_REVERSAL', 'LQSW-001', { swingLookback: 10, wickBodyRatio: 0.6, rsiMid: 50, atrMultSl: 1.3, rrRatio: 2.2 }),
      { mcPaths: 50, bootstrapIterations: 50 }
    );
    const lq2 = executeCanonicalResearchOn6YrArchive(
      makeBaseContract('LIQUIDITY_SWEEP_REVERSAL', 'LQSW-001', { swingLookback: 36, wickBodyRatio: 2.4, rsiMid: 50, atrMultSl: 1.3, rrRatio: 2.2 }),
      { mcPaths: 50, bootstrapIterations: 50 }
    );
    expect(lq2.validation.oosMetrics.totalTrades).toBeLessThan(lq1.validation.oosMetrics.totalTrades);
  }, 60000);

  it('8. M15/H1 memory bounds: LRU max 1 TF, compact H1/H4 closes < 5 MB, RSS well below 512 MB ceiling', () => {
    clearDukascopyArchiveCache();
    const h1Compact = loadCompactHigherTfCloses('H1');
    const h4Compact = loadCompactHigherTfCloses('H4');
    const compactBytes =
      h1Compact.closeTs.byteLength + h1Compact.bidClose.byteLength + h4Compact.closeTs.byteLength + h4Compact.bidClose.byteLength;
    expect(compactBytes).toBeLessThan(5 * 1024 * 1024);

    const m15 = loadDukascopyBidAskArchive('M15');
    const telAfterM15 = getDukascopyCacheTelemetry();
    expect(telAfterM15.cachedTimeframes.length).toBeLessThanOrEqual(1);
    expect(telAfterM15.rssBytes / (1024 * 1024)).toBeLessThan(480);

    const dirs = computeCausalMtfTrendDirsCompact(m15.bars.slice(-2000), h1Compact, h4Compact);
    expect(dirs.mtfCausalVerified).toBe(true);
    expect(dirs.h1Dirs.length).toBe(2000);
    expect(dirs.h4Dirs.length).toBe(2000);
    console.log('[MEMORY_STRESS_TELEMETRY]', JSON.stringify({ compactBytes, telAfterM15 }));
  }, 45000);

  it('9. Unchanged strict governance thresholds & atomic CEO decision synchronization across all 3 tables + reopen durability', () => {
    expect(STRICT_GOVERNANCE_THRESHOLDS.minDsr).toBe(0.95);
    expect(STRICT_GOVERNANCE_THRESHOLDS.maxPbo).toBe(0.5);
    expect(STRICT_GOVERNANCE_THRESHOLDS.maxBhFdrQ).toBe(0.05);
    expect(STRICT_GOVERNANCE_THRESHOLDS.minBootstrapCiLow).toBe(0);
    expect(STRICT_GOVERNANCE_THRESHOLDS.minWalkForwardPositiveRatio).toBeCloseTo(2 / 3, 5);
    expect(STRICT_GOVERNANCE_THRESHOLDS.maxMonteCarloDd95Pct).toBe(6.0);

    ensureStrategicOrchestratorTables();
    const now = new Date().toISOString();

    const makeStrat = (id: string, code: string) => {
      db.prepare(
        `INSERT OR REPLACE INTO strategies (
          id, name, code, status, market_regime, timeframe, backtest_status, oos_status, demo_status,
          hypothesis, entry_rules, exit_rules, stop_loss_rule, take_profit_rule,
          trade_management, no_trade_conditions, risk_notes, params_json, current_version, created_at, updated_at
        ) VALUES (?, ?, ?, 'DRAFT', 'TRENDING', 'H1', 'COMPLETED_VERIFIED', 'COMPLETED_VERIFIED', 'NOT_RUN',
          'h', 'e', 'x', 'sl', 'tp', 'tm', 'nt', 'rn', '{}', '1.0.0', ?, ?)`
      ).run(id, `Test ${id}`, code, now, now);
      db.prepare(
        `INSERT OR REPLACE INTO mgr2_approval_gates (
          strategy_id, development_done, historical_testing_done, oos_validation_done,
          realistic_cost_done, robustness_testing_done, mgr003_risk_review_status,
          mgr004_quality_review_status, ceo_approval_status, demo_trading_eligible,
          current_gate, blocking_reasons_json, updated_at
        ) VALUES (?, 1, 1, 1, 1, 1, 'APPROVED', 'APPROVED', 'PENDING', 0, 'CEO001_APPROVAL', '[]', ?)`
      ).run(id, now);
      db.prepare(
        `INSERT OR REPLACE INTO mgr2_strategy_protocols (
          strategy_id, protocol_stages_json, completed_stages_count, overfitting_risk,
          oos_verified, walk_forward_verified, sent_to_mgr3, sent_to_mgr4, submitted_to_ceo,
          validation_notes, updated_at
        ) VALUES (?, '[]', 7, 'LOW', 1, 1, 1, 1, 0, 'test', ?)`
      ).run(id, now);
    };

    // Case A: RETURNED_FOR_REVISION
    makeStrat('SYNC-REV-001', 'SR-001');
    // Case B: REJECTED
    makeStrat('SYNC-REJ-001', 'SJ-001');
    // Case C: APPROVED
    makeStrat('SYNC-APP-001', 'SA-001');

    const submitted = evaluateAndAutoSubmitEligibleStrategies('MGR-002');
    expect(submitted.submittedCount).toBe(3);

    const getSubId = (stratId: string) =>
      (db.prepare(`SELECT submission_id FROM ceo_strategy_submissions WHERE strategy_id = ?`).get(stratId) as { submission_id: string }).submission_id;

    const revId = getSubId('SYNC-REV-001');
    const rejId = getSubId('SYNC-REJ-001');
    const appId = getSubId('SYNC-APP-001');

    // RBAC strictly enforced
    expect(() => recordCeoSubmissionDecision(appId, 'CEO_APPROVED', 'bad', 'MGR-002', 'DIRECTOR')).toThrow(/FORBIDDEN/);
    expect(() => recordCeoSubmissionDecision(appId, 'CEO_APPROVED', 'bad', 'MGR-003', 'RISK OFFICER')).toThrow(/FORBIDDEN/);
    expect(() => recordCeoSubmissionDecision(appId, 'CEO_APPROVED', 'bad', 'MGR-004', 'AUDITOR')).toThrow(/FORBIDDEN/);

    // Execute all 3 decisions
    recordCeoSubmissionDecision(revId, 'CEO_RETURNED_FOR_REVISION', 'Revise entry filter', 'CEO-001', 'CEO');
    recordCeoSubmissionDecision(rejId, 'CEO_REJECTED', 'Insufficient edge', 'CEO-001', 'CEO');
    recordCeoSubmissionDecision(appId, 'CEO_APPROVED', 'All gates independently cleared (test)', 'CEO-001', 'CEO');

    // Duplicate final decision MUST be blocked
    expect(() => recordCeoSubmissionDecision(appId, 'CEO_REJECTED', 'dup', 'CEO-001', 'CEO')).toThrow(/INVALID_STATE_TRANSITION/);
    expect(() => recordCeoSubmissionDecision(rejId, 'CEO_APPROVED', 'dup', 'CEO-001', 'CEO')).toThrow(/INVALID_STATE_TRANSITION/);

    // Verify independent reopen persistence using a fresh read-only connection
    const verifyDb = new Database(getDatabaseFilePath(), { readonly: true });
    try {
      const readAll = (id: string) => ({
        sub: (verifyDb.prepare(`SELECT status FROM ceo_strategy_submissions WHERE strategy_id = ?`).get(id) as { status: string }).status,
        gate: verifyDb.prepare(`SELECT ceo_approval_status, current_gate, demo_trading_eligible FROM mgr2_approval_gates WHERE strategy_id = ?`).get(id) as {
          ceo_approval_status: string;
          current_gate: string;
          demo_trading_eligible: number;
        },
        strat: (verifyDb.prepare(`SELECT status FROM strategies WHERE id = ?`).get(id) as { status: string }).status,
      });

      const r = readAll('SYNC-REV-001');
      expect(r.sub).toBe('CEO_RETURNED_FOR_REVISION');
      expect(r.gate.ceo_approval_status).toBe('PENDING');
      expect(r.gate.current_gate).toBe('REVISION_REQUIRED');
      expect(r.gate.demo_trading_eligible).toBe(0);
      expect(r.strat).toBe('DRAFT');

      const j = readAll('SYNC-REJ-001');
      expect(j.sub).toBe('CEO_REJECTED');
      expect(j.gate.ceo_approval_status).toBe('REJECTED');
      expect(j.gate.current_gate).toBe('CEO_REJECTED');
      expect(j.gate.demo_trading_eligible).toBe(0);
      expect(j.strat).toBe('REJECTED');

      const a = readAll('SYNC-APP-001');
      expect(a.sub).toBe('CEO_APPROVED');
      expect(a.gate.ceo_approval_status).toBe('APPROVED');
      expect(a.gate.current_gate).toBe('DEMO_TRADING_ELIGIBLE');
      expect(a.gate.demo_trading_eligible).toBe(1);
      expect(a.strat).toBe('APPROVED');
    } finally {
      verifyDb.close();
    }
  });
});
