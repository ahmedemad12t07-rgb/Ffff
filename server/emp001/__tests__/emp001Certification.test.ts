import http from 'node:http';
import os from 'node:os';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, getDatabaseFilePath, initDatabase } from '../../db.ts';
import { signSessionToken, type AuthUser } from '../../auth.ts';
import { registerApiRoutes } from '../../routes.ts';
import { setOfflineBuildMode } from '../../offlineMode.ts';
import { getUnifiedXauusdCandles } from '../../engines/unifiedMarketDataHub.ts';
import {
  generateExplicitDemoResearchFixture,
  parseCsvToRawCandles,
  persistCanonicalDataset,
  validateCanonicalOhlcSeries,
} from '../dataValidationModule.ts';
import {
  classifyStructureAndDetectEvents,
  computeWilderAtr,
  detectCausalDcVolatilitySwings,
  getActiveSwingConfig,
} from '../swingAndStructureModule.ts';
import {
  evaluateEmp001Gates,
  evaluateGroundTruthMatching,
  getEmp001DashboardState,
  recordGroundTruthAnnotation,
  runEmp001TestSuite,
  runMultiTimeframeCausalSync,
  runQuantStructureExperiment,
  runStructuralAnalysisAndPersist,
} from '../multiTimeframeAndEvalModule.ts';

function seedSyntheticMarketDataLiveSeries(
  tf: 'M15' | 'H1' | 'H4',
  opts: { count: number; endMs: number; dataSource: string; basePrice?: number; stepOffsetMs?: number }
) {
  const stepMs = tf === 'M15' ? 15 * 60_000 : tf === 'H1' ? 60 * 60_000 : 4 * 60 * 60_000;
  const ins = db.prepare(
    `INSERT OR REPLACE INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
     VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, 250, 0.35, ?, 0)`
  );
  let px = opts.basePrice ?? 3500;
  const tx = db.transaction(() => {
    for (let i = 0; i < opts.count; i++) {
      const ts = opts.endMs - (opts.count - 1 - i) * stepMs + (opts.stepOffsetMs ?? 0);
      const wave = Math.sin(i * 0.4) * 3.2 + (i % 5 === 0 ? -1.4 : 0.9);
      const open = Number(px.toFixed(2));
      const close = Number((open + wave).toFixed(2));
      const high = Number((Math.max(open, close) + 1.9).toFixed(2));
      const low = Number((Math.min(open, close) - 1.8).toFixed(2));
      ins.run(tf, ts, open, high, low, close, opts.dataSource);
      px = close;
    }
  });
  tx();
}

describe('EMP-001 TITAN SUPREME — Comprehensive Phase 4 Readiness Certification Suite', () => {
  let server: http.Server;
  let baseUrl = '';
  let superAdminToken = '';
  let auditorToken = '';
  let analystToken = '';
  let directorToken = '';
  let viewerToken = '';

  beforeAll(async () => {
    const dbPath = getDatabaseFilePath();
    expect(dbPath.startsWith(os.tmpdir())).toBe(true);
    expect(dbPath).not.toContain('supreme_gold.db');
    initDatabase();

    const now = new Date().toISOString();
    const mkUser = (id: string, email: string, role_id: string, full_name: string): AuthUser => {
      db.prepare(
        `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
         VALUES (?, ?, ?, 'unused:hash', ?, 'ACTIVE', ?)`
      ).run(id, email, full_name, role_id, now);
      return { id, email, full_name, role_id, status: 'ACTIVE' };
    };

    superAdminToken = signSessionToken(mkUser('CERT-ADMIN', 'cert-admin@local.invalid', 'SUPER ADMIN', 'Cert Admin'));
    auditorToken = signSessionToken(mkUser('MGR-004', 'cert-mgr4@local.invalid', 'AUDITOR', 'Cert Auditor MGR-004'));
    analystToken = signSessionToken(mkUser('EMP-001', 'cert-emp1@local.invalid', 'ANALYST', 'Cert EMP-001'));
    directorToken = signSessionToken(mkUser('MGR-001', 'cert-mgr1@local.invalid', 'DIRECTOR', 'Cert Director MGR-001'));
    viewerToken = signSessionToken(mkUser('CERT-VIEWER', 'cert-viewer@local.invalid', 'VIEWER', 'Cert Viewer'));

    const app = express();
    app.use(express.json({ limit: '5mb' }));
    registerApiRoutes(app);
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    setOfflineBuildMode(false, 'VITEST');
    vi.restoreAllMocks();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  beforeEach(() => {
    setOfflineBuildMode(false, 'VITEST');
    vi.restoreAllMocks();
  });

  it('1. Enforces XAUUSD-only scope and rejects any non-XAUUSD instrument with HARD_BLOCKER', () => {
    const res = validateCanonicalOhlcSeries({
      datasetId: 'CERT-NON-XAUUSD',
      instrument: 'EURUSD',
      timeframe: 'M15',
      provider: 'UNIT_PROBE',
      timezone: 'UTC',
      precisionDigits: 2,
      tickSize: 0.01,
      rawCandles: [{ timestamp: 1730000000000, open: 1.08, high: 1.09, low: 1.07, close: 1.085 }],
    });
    expect(res.summary.blocked).toBe(true);
    expect(res.summary.issues.some((i) => i.code === 'INSTRUMENT_NOT_XAUUSD' && i.severity === 'HARD_BLOCKER')).toBe(true);

    // Row-level non-XAUUSD rejection inside CSV/raw array
    const rowRes = validateCanonicalOhlcSeries({
      datasetId: 'CERT-ROW-NON-XAU',
      instrument: 'XAUUSD',
      timeframe: 'M15',
      provider: 'UNIT_PROBE',
      timezone: 'UTC',
      precisionDigits: 2,
      tickSize: 0.01,
      rawCandles: [{ timestamp: 1730000000000, open: 2650, high: 2655, low: 2648, close: 2652, instrument: 'GBPUSD' }],
    });
    expect(rowRes.summary.blocked).toBe(true);
    expect(rowRes.summary.issues.some((i) => i.code === 'INSTRUMENT_NOT_XAUUSD')).toBe(true);
  });

  it('2. Blocks corrupt, duplicate, non-positive, out-of-order, mixed-provider, and future candles while excluding incomplete candles cleanly', () => {
    const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const badSeries = validateCanonicalOhlcSeries({
      datasetId: 'CERT-BAD-SERIES',
      instrument: 'XAUUSD',
      timeframe: 'M15',
      provider: 'PROVIDER_A',
      timezone: 'UTC',
      precisionDigits: 2,
      tickSize: 0.01,
      nowMs,
      rawCandles: [
        { timestamp: nowMs - 60 * 60_000, open: 2650, high: 2655, low: 2648, close: 2653, provider: 'PROVIDER_A' },
        { timestamp: nowMs - 60 * 60_000, open: 2650, high: 2655, low: 2648, close: 2653, provider: 'PROVIDER_A' }, // duplicate
        { timestamp: nowMs - 90 * 60_000, open: 2650, high: 2640, low: 2660, close: 2652, provider: 'PROVIDER_A' }, // out of order + invalid OHLC
        { timestamp: nowMs - 30 * 60_000, open: -10, high: 2655, low: -20, close: 2651, provider: 'PROVIDER_B' }, // non-positive + mixed provider
        { timestamp: nowMs + 30 * 60_000, open: 2650, high: 2655, low: 2648, close: 2651, provider: 'PROVIDER_A' }, // future
      ],
    });
    expect(badSeries.summary.blocked).toBe(true);
    const codes = new Set(badSeries.summary.issues.map((i) => i.code));
    expect(codes.has('DUPLICATE_TIMESTAMP')).toBe(true);
    expect(codes.has('OUT_OF_ORDER')).toBe(true);
    expect(codes.has('INVALID_OHLC')).toBe(true);
    expect(codes.has('NON_POSITIVE_PRICE')).toBe(true);
    expect(codes.has('MIXED_PROVIDERS')).toBe(true);
    expect(codes.has('FUTURE_TIMESTAMP')).toBe(true);

    // Incomplete candle accepted as WARNING during ingestion, then strictly ignored by causal swing detector
    const mixedComp = validateCanonicalOhlcSeries({
      datasetId: 'CERT-INCOMPLETE',
      instrument: 'XAUUSD',
      timeframe: 'M15',
      provider: 'PROVIDER_A',
      timezone: 'UTC',
      precisionDigits: 2,
      tickSize: 0.01,
      nowMs,
      rawCandles: [
        { timestamp: nowMs - 45 * 60_000, open: 2650, high: 2654, low: 2648, close: 2652, completeness_status: 'COMPLETE' },
        { timestamp: nowMs - 15 * 60_000, open: 2652, high: 2656, low: 2650, close: 2655, completeness_status: 'INCOMPLETE' },
      ],
    });
    expect(mixedComp.summary.blocked).toBe(false);
    expect(mixedComp.summary.incompleteCount).toBe(1);
    const sw = detectCausalDcVolatilitySwings(
      mixedComp.candles,
      'CERT-INC',
      getActiveSwingConfig(),
      nowMs + 30 * 60_000
    );
    expect(sw.excludedIncompleteCandles).toBe(1);
  });

  it('3. Computes exact deterministic Wilder RMA ATR(14) matching hand calculation', () => {
    const baseMs = Date.UTC(2026, 11, 10, 0, 0, 0);
    // Construct 17 candles where TR for i=1..14 is exact known constants, and TR[15], TR[16] follow recursive Wilder RMA
    const candles = Array.from({ length: 17 }, (_, i) => {
      const tr = i <= 14 ? 4 : i === 15 ? 10 : 3;
      return {
        candle_id: `C-${i}`,
        dataset_id: 'ATR-DS',
        instrument: 'XAUUSD' as const,
        timeframe: 'M15' as const,
        ts: baseMs + i * 15 * 60_000,
        candle_close_time: new Date(baseMs + (i + 1) * 15 * 60_000).toISOString(),
        availability_time: new Date(baseMs + (i + 1) * 15 * 60_000).toISOString(),
        arrival_time: new Date(baseMs + (i + 1) * 15 * 60_000).toISOString(),
        open: 2600,
        high: 2600 + tr,
        low: 2600,
        close: 2600,
        tick_volume: 100,
        real_volume: null,
        provider: 'ATR_TEST',
        timezone: 'UTC',
        precision_digits: 2,
        tick_size: 0.01,
        completeness_status: 'COMPLETE' as const,
      };
    });

    const atr = computeWilderAtr(candles, 14);
    expect(atr.slice(0, 14).every((v) => v === null)).toBe(true);
    expect(atr[14]).toBe(4); // SMA of TR[1..14] = 4.0000
    // ATR[15] = (4*13 + 10) / 14 = 62 / 14 = 4.428571...
    expect(atr[15]).toBeCloseTo(62 / 14, 4);
    // ATR[16] = ((62/14)*13 + 3) / 14
    const expected16 = ((62 / 14) * 13 + 3) / 14;
    expect(atr[16]).toBeCloseTo(expected16, 4);
  });

  it('4. Enforces causal swing confirmation, HH/HL/LH/LL classification, BOS/CHOCH/MSS separation, and wick NOT CONFIRMED rule', () => {
    const raw = generateExplicitDemoResearchFixture('M15', 140);
    const { candles } = validateCanonicalOhlcSeries({
      datasetId: 'CERT-STRUCT',
      instrument: 'XAUUSD',
      timeframe: 'M15',
      provider: 'FIXTURE',
      timezone: 'UTC',
      precisionDigits: 2,
      tickSize: 0.01,
      rawCandles: raw,
    });
    const cfg = getActiveSwingConfig();
    const midEvalMs = Date.parse(candles[70].availability_time);
    const endEvalMs = Date.parse(candles[candles.length - 1].availability_time);

    const midRun = detectCausalDcVolatilitySwings(candles, 'CERT-MID', cfg, midEvalMs);
    expect(midRun.excludedFutureCandles).toBe(candles.length - 71);
    for (const s of midRun.swings) {
      expect(Date.parse(s.availability_time)).toBeLessThanOrEqual(midEvalMs);
      if (s.state === 'CONFIRMED' && s.confirmation_time) {
        expect(Date.parse(s.confirmation_time)).toBeGreaterThanOrEqual(Date.parse(s.candidate_time));
      }
    }

    const fullRun = detectCausalDcVolatilitySwings(candles, 'CERT-FULL', cfg, endEvalMs);
    const confirmedTags = new Set(fullRun.swings.filter((s) => s.state === 'CONFIRMED').map((s) => s.label_tag));
    expect(confirmedTags.has('INITIAL')).toBe(true);
    expect(['HH', 'HL', 'LH', 'LL'].some((t) => confirmedTags.has(t as any))).toBe(true);

    const cls = classifyStructureAndDetectEvents({
      candles,
      swings: fullRun.swings,
      atrSeries: fullRun.atrSeries,
      runId: 'CERT-FULL',
      timeframe: 'M15',
    });
    expect(cls.regimeAndLiquidity.orderBookConnected).toBe(false);
    expect(cls.regimeAndLiquidity.atrCurrent).not.toBeNull();
    const types = new Set(cls.events.map((e) => e.event_type));
    expect(types.has('BOS') || types.has('CHOCH')).toBe(true);
    // MSS confirmation rule strictly mentions CHOCH and displacement >= 0.9*ATR
    for (const m of cls.events.filter((e) => e.event_type === 'MSS')) {
      expect(m.confirmation_rule).toContain('CHOCH');
      expect(m.confirmation_rule).toContain('ATR');
    }
    // Wick-only events are explicitly NOT CONFIRMED with null confirmation_time
    for (const w of cls.events.filter((e) => e.event_type === 'NOT CONFIRMED')) {
      expect(w.confirmation_time).toBeNull();
    }
  });

  it('5. Enforces M15 primary + H1/H4 MTF causal sync, future-leak protection, and explicit fixture vs live distinction', () => {
    const m15Raw = generateExplicitDemoResearchFixture('M15', 140);
    const h1Raw = generateExplicitDemoResearchFixture('H1', 60);
    const h4Raw = generateExplicitDemoResearchFixture('H4', 35);

    const m15 = persistCanonicalDataset(
      { timeframe: 'M15', provider: 'EXPLICIT_DEMO_RESEARCH_FIXTURE', timezone: 'UTC', precisionDigits: 2, tickSize: 0.01, rawCandles: m15Raw, isDemoOrFixture: true },
      'CERT-ADMIN',
      'SUPER ADMIN'
    );
    const h1 = persistCanonicalDataset(
      { timeframe: 'H1', provider: 'EXPLICIT_DEMO_RESEARCH_FIXTURE', timezone: 'UTC', precisionDigits: 2, tickSize: 0.01, rawCandles: h1Raw, isDemoOrFixture: true },
      'CERT-ADMIN',
      'SUPER ADMIN'
    );
    const h4 = persistCanonicalDataset(
      { timeframe: 'H4', provider: 'EXPLICIT_DEMO_RESEARCH_FIXTURE', timezone: 'UTC', precisionDigits: 2, tickSize: 0.01, rawCandles: h4Raw, isDemoOrFixture: true },
      'CERT-ADMIN',
      'SUPER ADMIN'
    );

    const earlyEvalIso = new Date(Date.now() - 40 * 60 * 60_000).toISOString();
    const mtf = runMultiTimeframeCausalSync(
      { m15DatasetId: m15.datasetId, h1DatasetId: h1.datasetId, h4DatasetId: h4.datasetId },
      earlyEvalIso
    );
    expect(mtf.timeframes.H4.excludedFutureCandles).toBeGreaterThan(0);
    expect(mtf.timeframes.H1.excludedFutureCandles).toBeGreaterThan(0);
    expect(['ALIGNED_BULLISH', 'ALIGNED_BEARISH', 'CONFLICT', 'INSUFFICIENT_HIGHER_TF_DATA']).toContain(mtf.status);

    // Full structural report explicitly marks demo fixture & NOT CALIBRATED
    const analysis = runStructuralAnalysisAndPersist(
      { datasetId: m15.datasetId, h1DatasetId: h1.datasetId, h4DatasetId: h4.datasetId },
      'CERT-ADMIN',
      'SUPER ADMIN'
    );
    expect(analysis.report.instrument).toBe('XAUUSD');
    expect(analysis.report.analysis_timeframe).toBe('M15');
    expect(analysis.report.supporting_timeframes).toEqual(['H1', 'H4']);
    expect(analysis.report.data_source).toContain('NOT LIVE BROKER DATA');
    expect(analysis.report.calibration_and_statistical_status).toBe('NOT CALIBRATED');

    // Enforce immutable report trigger trg_emp001_reports_no_delete
    expect(() =>
      db.prepare(`DELETE FROM emp001_reports WHERE report_id = ?`).run(analysis.report.report_id)
    ).toThrow(/IMMUTABLE REPORT/i);

    // Ground truth 1-to-1 matcher & experiment calibration guard
    const confirmed = analysis.events.find((e) => e.event_type === 'BOS' || e.event_type === 'CHOCH');
    expect(confirmed).toBeDefined();
    recordGroundTruthAnnotation(
      {
        datasetId: m15.datasetId,
        timeframe: 'M15',
        eventType: confirmed!.event_type as 'BOS' | 'CHOCH' | 'MSS',
        direction: confirmed!.direction as 'BULLISH' | 'BEARISH',
        eventTime: confirmed!.event_time,
        price: confirmed!.break_price ?? 2650,
        reviewerId: 'MGR-004',
        blindReview: true,
        adjudicationStatus: 'ADJUDICATED',
      },
      'MGR-004',
      'AUDITOR'
    );
    const gtEval = evaluateGroundTruthMatching(m15.datasetId, 60);
    expect(gtEval.truePositives).toBeGreaterThanOrEqual(1);
    expect(gtEval.profitabilityClaimed).toBe(false);

    const exp = runQuantStructureExperiment(
      { datasetId: m15.datasetId, researchQuestion: 'Cert OOS Check', randomSeed: 99 },
      'CERT-ADMIN',
      'SUPER ADMIN'
    );
    expect(exp.calibration_status).toBe('NOT CALIBRATED');
  });

  it('6. Prevents interleaved older Yahoo GC=F rows in market_data from truncating homogeneous Deriv WS M15/H1 series', () => {
    db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();
    const tuesdayEnd = Date.parse('2026-12-22T14:30:00.000Z');
    // Seed 200 Deriv WS M15 bars + interleaved Yahoo GC=F rows shifted by 5.5m (older tail)
    seedSyntheticMarketDataLiveSeries('M15', {
      count: 200,
      endMs: tuesdayEnd,
      dataSource: 'Deriv WebSocket (frxXAUUSD)',
      basePrice: 3560,
    });
    seedSyntheticMarketDataLiveSeries('M15', {
      count: 120,
      endMs: tuesdayEnd - 50 * 60_000,
      stepOffsetMs: 330_000,
      dataSource: 'Yahoo Finance (GC=F XAUUSD)',
      basePrice: 3562,
    });

    const loaded = getUnifiedXauusdCandles('M15', { limit: 180, mode: 'LIVE', nowMs: tuesdayEnd + 60_000 });
    expect(loaded.bars.length).toBe(180);
    expect(loaded.dataSource).toBe('Deriv WebSocket (frxXAUUSD)');
    expect(loaded.bars.every((b) => b.data_source === 'Deriv WebSocket (frxXAUUSD)')).toBe(true);
    expect(loaded.isMonotonic).toBe(true);
    expect(loaded.hasDuplicateTimestamps).toBe(false);
  });

  it('7. Tests API endpoints, 503 outage handling, 403 execution block, CSV ingestion, and independent MGR-004 governance RBAC', async () => {
    // a. Unauthenticated denied 401
    const unauth = await fetch(`${baseUrl}/api/emp001/state`);
    expect(unauth.status).toBe(401);

    // b. VIEWER blocked from write endpoints (403)
    const viewerPost = await fetch(`${baseUrl}/api/emp001/load-fixture`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${viewerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeframe: 'M15', count: 80 }),
    });
    expect(viewerPost.status).toBe(403);

    // c. Trade execution ALWAYS blocked 403 READ_ONLY_PROHIBITED even for SUPER ADMIN
    const execProbe = await fetch(`${baseUrl}/api/emp001/execute-order`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: 'XAUUSD', side: 'BUY', lots: 0.1 }),
    });
    expect(execProbe.status).toBe(403);
    const execBody = await execProbe.json();
    expect(execBody.error).toContain('READ_ONLY_PROHIBITED');

    // d. CSV ingest HTTP contract (valid + corrupt rejection 422)
    const csvHeader = 'timestamp,open,high,low,close,tick_volume';
    const csvRows = Array.from({ length: 45 }, (_, i) => {
      const ts = new Date(Date.UTC(2026, 11, 18, 0, 0) + i * 15 * 60_000).toISOString();
      const o = 3550 + Math.sin(i * 0.4) * 3;
      const c = o + (i % 2 === 0 ? 1.5 : -1.1);
      return `${ts},${o.toFixed(2)},${(Math.max(o, c) + 1.2).toFixed(2)},${(Math.min(o, c) - 1.1).toFixed(2)},${c.toFixed(2)},120`;
    });
    const okCsvRes = await fetch(`${baseUrl}/api/emp001/ingest-csv`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${analystToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ csvText: [csvHeader, ...csvRows].join('\n'), timeframe: 'M15', provider: 'CERT_CSV' }),
    });
    expect(okCsvRes.status).toBe(201);
    const okCsvJson = await okCsvRes.json();
    expect(okCsvJson.storedCandles).toBe(45);

    const badCsvRes = await fetch(`${baseUrl}/api/emp001/ingest-csv`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${analystToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        csvText: 'timestamp,open,high,low,close\n2026-12-18T00:00:00Z,3550,3540,3560,3545',
        timeframe: 'M15',
      }),
    });
    expect(badCsvRes.status).toBe(422);

    // e. Data outage / offline mode -> sync-live returns 503 cleanly without fabricating candles
    setOfflineBuildMode(true, 'CERT_OUTAGE_TEST');
    db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();
    const outageSync = await fetch(`${baseUrl}/api/emp001/sync-live`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${analystToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeframe: 'M15', count: 180 }),
    });
    expect(outageSync.status).toBe(503);
    setOfflineBuildMode(false, 'CERT_OUTAGE_TEST');

    // f. Run EMP-001 test suite via HTTP & enforce independent MGR-004 gate approval (no self/MGR-001 approval)
    const testRunRes = await fetch(`${baseUrl}/api/emp001/tests/run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${analystToken}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(testRunRes.status).toBe(200);
    const testRunJson = await testRunRes.json();
    expect(testRunJson.passedCount).toBe(12);
    expect(testRunJson.totalCount).toBe(12);

    // EMP-001 self-approval rejected 403
    const selfGateRes = await fetch(`${baseUrl}/api/emp001/gates/review`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${analystToken}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(selfGateRes.status).toBe(403);

    // MGR-001 operational director cannot approve EMP-001 gates (403)
    const mgr1GateRes = await fetch(`${baseUrl}/api/emp001/gates/review`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${directorToken}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(mgr1GateRes.status).toBe(403);

    // MGR-004 AUDITOR CAN review and produces honest APPROVED_WITH_LIMITATIONS
    const mgr4GateRes = await fetch(`${baseUrl}/api/emp001/gates/review`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${auditorToken}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(mgr4GateRes.status).toBe(200);

    const state = getEmp001DashboardState();
    expect(state.identity.testStatus).toBe('TESTED');
    expect(state.identity.approvalStatus).toBe('APPROVED_WITH_LIMITATIONS');
    expect(state.summary.passedTests).toBe(12);
    expect(state.summary.limitationGates).toBeGreaterThanOrEqual(1);

    const agentRow = db.prepare(`SELECT test_status, approval_status FROM agents WHERE id = 'EMP-001'`).get() as {
      test_status: string;
      approval_status: string;
    };
    expect(agentRow.test_status).toBe('TESTED');
    expect(agentRow.approval_status).toBe('APPROVED_WITH_LIMITATIONS');

    const mgr1Row = db.prepare(`SELECT test_status FROM mgr1_specialists WHERE specialist_id = 'EMP-001'`).get() as {
      test_status: string;
    };
    expect(mgr1Row.test_status).toBe('PASS');

    // CSV parser rejects empty input
    expect(() => parseCsvToRawCandles('only_header')).toThrow();
  });
});
