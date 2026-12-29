import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it as test } from 'vitest';
import Database from 'better-sqlite3';

import {
  ensureMindLearningSqliteSchemaOn,
  parseJsonSafe,
  pushMindLearningToPostgres,
} from '../../persistence/mindLearningPostgres.ts';
import {
  probeEmp005PythonWorker,
  validatePythonWorkerUrl,
} from '../../../EMP_005_QUANT/backend/integrations/pythonWorkerClient.ts';
import { getEmp006PythonWorkerStatus } from '../../../EMP_006_LIQUIDITY/backend_ts/governanceReportAndHandoffEngine.ts';
import { deriveDerivTickDisplayState } from '../../../src/components/DerivBrokerPanel.tsx';
import { runSpecialistEmp004 } from '../../engines/marketIntelligenceEngine.ts';
import { computeStatisticalValidation } from '../../../EMP_005_QUANT/backend/validation/statisticalAndValidationEngine.ts';
import { isOfflineBuildMode } from '../../offlineMode.ts';

function readText(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

// ============================
// ISS-005: PostgreSQL Learning Integrity (pagination, ACTIVE uniqueness, conflict safety)
// ============================
test('ISS-005: pushMindLearningToPostgres paginates >500 validation runs without truncation', async () => {
  const memDb = new Database(':memory:');
  ensureMindLearningSqliteSchemaOn(memDb);

  const insertVal = memDb.prepare(
    `INSERT INTO pg_mind_validation_runs (
      id, mind_id, candidate_version_id, baseline_version_id, passed, sample_size, paired_count,
      p_value, fdr_q_value, ci_low, ci_high, wilcoxon_stat, dsr, pbo, brier_score, ece,
      cost_stress_passed, reproducibility_hash, details_json, created_at
    ) VALUES (?, 'EMP-005', 'ver-1', NULL, 1, 50, 50, 0.01, 0.02, 0.01, 0.2, 100, 0.8, 0.1, 0.15, 0.03, 1, 'hash', '{}', ?)`
  );
  const insertTx = memDb.transaction(() => {
    for (let i = 0; i < 620; i += 1) {
      const ts = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
      insertVal.run(`vr-${String(i).padStart(4, '0')}`, ts);
    }
  });
  insertTx();

  const seenValidationIds = new Set<string>();
  const mockPool = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes('INSERT INTO pg_mind_validation_runs') && params && typeof params[0] === 'string') {
        seenValidationIds.add(params[0]);
      }
      return { rows: [], rowCount: 0 };
    },
    connect: async () => ({
      query: async () => ({ rows: [], rowCount: 0 }),
      release: () => {},
    }),
  } as any;

  await pushMindLearningToPostgres(mockPool, memDb);
  assert.equal(seenValidationIds.size, 620, 'All 620 validation runs must be pushed without LIMIT 500 truncation');
  assert.ok(seenValidationIds.has('vr-0000') && seenValidationIds.has('vr-0619'));
  memDb.close();
});

test('ISS-005: SQLite partial unique index prevents duplicate ACTIVE weight versions per mind', () => {
  const memDb = new Database(':memory:');
  ensureMindLearningSqliteSchemaOn(memDb);

  const insertVer = memDb.prepare(
    `INSERT INTO pg_mind_weight_versions (
      id, mind_id, version_number, status, weights_json, bounds_json, reward_score_at_save,
      sha256_hash, change_reason, created_at
    ) VALUES (?, 'EMP-005', ?, 'ACTIVE', '{}', '{}', 0, 'sha', 'test', '2026-01-01T00:00:00Z')`
  );
  insertVer.run('v-1', 1);
  assert.throws(
    () => insertVer.run('v-2', 2),
    /UNIQUE constraint failed/i,
    'Second ACTIVE version for same mind must be rejected by idx_pg_mind_active_unique'
  );
  memDb.close();
});

// ============================
// ISS-008: Python Workers Security & Node Client Fail-Closed
// ============================
test('ISS-008: EMP-005 Node client blocks SSRF metadata hosts and fails closed without URL/token', async () => {
  assert.equal(validatePythonWorkerUrl('http://169.254.169.254/latest/meta-data/').valid, false);
  assert.equal(validatePythonWorkerUrl('http://metadata.google.internal/').valid, false);
  assert.equal(validatePythonWorkerUrl('http://example.com/health').valid, false);
  assert.equal(validatePythonWorkerUrl('https://quant-worker.example.com').valid, true);
  assert.equal(validatePythonWorkerUrl('http://127.0.0.1:8001').valid, true);

  const prevUrl = process.env.EMP005_PYTHON_WORKER_URL;
  const prevTok = process.env.EMP005_PYTHON_WORKER_TOKEN;
  const prevOff = process.env.OFFLINE_BUILD_MODE;
  try {
    process.env.OFFLINE_BUILD_MODE = 'false';
    delete process.env.EMP005_PYTHON_WORKER_URL;
    delete process.env.EMP005_PYTHON_WORKER_TOKEN;
    const noUrl = await probeEmp005PythonWorker();
    assert.equal(noUrl.reachable, false);
    assert.equal(noUrl.status, 'DEGRADED_UNCONFIGURED');

    process.env.EMP005_PYTHON_WORKER_URL = 'http://127.0.0.1:1';
    delete process.env.EMP005_PYTHON_WORKER_TOKEN;
    const noTok = await probeEmp005PythonWorker();
    assert.equal(noTok.reachable, false);
    assert.equal(noTok.status, 'DEGRADED_UNCONFIGURED');
    assert.match(noTok.detail, /MISSING TOKEN/i);

    const ssrf = await probeEmp005PythonWorker('http://169.254.169.254/latest/meta-data/');
    assert.equal(ssrf.reachable, false);
    assert.equal(ssrf.status, 'SSRF_BLOCKED');
  } finally {
    if (prevUrl === undefined) delete process.env.EMP005_PYTHON_WORKER_URL; else process.env.EMP005_PYTHON_WORKER_URL = prevUrl;
    if (prevTok === undefined) delete process.env.EMP005_PYTHON_WORKER_TOKEN; else process.env.EMP005_PYTHON_WORKER_TOKEN = prevTok;
    if (prevOff === undefined) delete process.env.OFFLINE_BUILD_MODE; else process.env.OFFLINE_BUILD_MODE = prevOff;
  }
});

test('ISS-008: EMP-005 routes guard overrideUrl for non-write roles and block execute-order with 403', () => {
  const routes = readText('EMP_005_QUANT/backend/routes/registerEmp005Routes.ts');
  assert.match(routes, /rawOverride\s*&&\s*!EMP005_WRITE_ROLES\.includes/);
  assert.match(routes, /\/execute-order[\s\S]{0,200}403/);
  const client = readText('EMP_005_QUANT/backend/integrations/pythonWorkerClient.ts');
  assert.match(client, /finally\s*\{\s*clearTimeout\(timer\);\s*\}/);
});

// ============================
// ISS-009: Render Python Worker Configuration Honesty
// ============================
test('ISS-009: EMP-006 worker status never claims CONFIGURED_READY from URL alone', () => {
  const offlineActive = isOfflineBuildMode();
  const prevUrl = process.env.EMP006_PYTHON_WORKER_URL;
  const prevTok = process.env.EMP006_PYTHON_WORKER_TOKEN;
  try {
    delete process.env.EMP006_PYTHON_WORKER_URL;
    delete process.env.EMP006_PYTHON_WORKER_TOKEN;
    const none = getEmp006PythonWorkerStatus();
    assert.equal(none.reachable, false);
    assert.equal(none.status, offlineActive ? 'OFFLINE_BUILD_MODE_ACTIVE' : 'NOT_DEPLOYED_FALLBACK_ACTIVE');

    process.env.EMP006_PYTHON_WORKER_URL = 'https://emp006-worker.internal';
    const urlOnly = getEmp006PythonWorkerStatus();
    assert.equal(urlOnly.reachable, false);
    assert.equal(urlOnly.status, offlineActive ? 'OFFLINE_BUILD_MODE_ACTIVE' : 'CONFIGURED_MISSING_TOKEN');

    process.env.EMP006_PYTHON_WORKER_TOKEN = 'test-token-placeholder';
    const withToken = getEmp006PythonWorkerStatus();
    assert.equal(withToken.reachable, false);
    assert.equal(withToken.tokenConfigured, true);
    assert.equal(withToken.status, offlineActive ? 'OFFLINE_BUILD_MODE_ACTIVE' : 'CONFIGURED_UNVERIFIED');
  } finally {
    if (prevUrl === undefined) delete process.env.EMP006_PYTHON_WORKER_URL; else process.env.EMP006_PYTHON_WORKER_URL = prevUrl;
    if (prevTok === undefined) delete process.env.EMP006_PYTHON_WORKER_TOKEN; else process.env.EMP006_PYTHON_WORKER_TOKEN = prevTok;
  }
});

// ============================
// ISS-010: Honest Market UI (Deriv tick states & no hardcoded prices)
// ============================
test('ISS-010: DerivBrokerPanel derives LIVE / STALE / OFFLINE / DISCONNECTED / UNAVAILABLE / DEMO honestly', () => {
  const src = readText('src/components/DerivBrokerPanel.tsx');
  assert.ok(!src.includes('2,654.40') && !src.includes('2654.40'), 'Hardcoded price 2,654.40 must stay removed');
  assert.ok(!src.includes('0.25'), 'Hardcoded spread 0.25 must stay removed');

  const nowMs = Date.UTC(2026, 11, 24, 9, 0, 0);
  const freshEpoch = Math.floor(nowMs / 1000) - 10;
  const staleEpoch = Math.floor(nowMs / 1000) - 300;
  const demoAccount = {
    loginid: 'VRTC1', fullname: 'Demo', email: 'd@example.com', balance: 10000,
    currency: 'USD', is_virtual: 1, scopes: ['read'], landing_company_name: 'svg', last_authorized_at: '',
  };

  assert.equal(deriveDerivTickDisplayState(null, nowMs).state, 'UNAVAILABLE');
  assert.equal(
    deriveDerivTickDisplayState({ connected: true, offlineBuildMode: false, account: demoAccount, lastTick: null }, nowMs).state,
    'UNAVAILABLE'
  );

  const live = deriveDerivTickDisplayState({
    connected: true,
    offlineBuildMode: false,
    account: demoAccount,
    lastTick: { symbol: 'XAUUSD', deriv_symbol: 'frxXAUUSD', quote: 2700, bid: 2699.8, ask: 2700.2, spread: 0.4, timestamp: '', epoch: freshEpoch },
  }, nowMs);
  assert.equal(live.state, 'LIVE');
  assert.ok(live.label.includes('LIVE') && live.label.includes('DEMO'));

  const stale = deriveDerivTickDisplayState({
    connected: true,
    offlineBuildMode: false,
    account: demoAccount,
    lastTick: { symbol: 'XAUUSD', deriv_symbol: 'frxXAUUSD', quote: 2700, bid: 2699.8, ask: 2700.2, spread: 0.4, timestamp: '', epoch: staleEpoch },
  }, nowMs);
  assert.equal(stale.state, 'STALE');
  assert.ok(!stale.label.includes('· LIVE'), 'Stale tick must NEVER carry LIVE label');

  const offline = deriveDerivTickDisplayState({
    connected: true,
    offlineBuildMode: true,
    account: demoAccount,
    lastTick: { symbol: 'XAUUSD', deriv_symbol: 'frxXAUUSD', quote: 2700, bid: 2699.8, ask: 2700.2, spread: 0.4, timestamp: '', epoch: freshEpoch },
  }, nowMs);
  assert.equal(offline.state, 'OFFLINE');
  assert.ok(!offline.label.includes('· LIVE'));

  const disc = deriveDerivTickDisplayState({
    connected: false,
    offlineBuildMode: false,
    account: demoAccount,
    lastTick: { symbol: 'XAUUSD', deriv_symbol: 'frxXAUUSD', quote: 2700, bid: 2699.8, ask: 2700.2, spread: 0.4, timestamp: '', epoch: freshEpoch },
  }, nowMs);
  assert.equal(disc.state, 'DISCONNECTED');
  assert.ok(!disc.label.includes('· LIVE'));
});

// ============================
// ISS-012: Mathematical & Statistical Integrity
// ============================
test('ISS-012 (EMP-004): RSI handles flat (50.0), monotonic up (100.0), and monotonic down (0.0) without false bullish bias', () => {
  const mkBars = (closes: number[]) =>
    closes.map((c, idx) => ({
      ts: Date.UTC(2026, 0, 1, 0, idx * 15),
      open: c,
      high: c + 0.5,
      low: c - 0.5,
      close: c,
      volume: 100,
      spread: 0.2,
      data_source: 'TEST_FIXTURE',
      is_demo: 1,
    }));

  const flat = runSpecialistEmp004('M15', mkBars(Array.from({ length: 60 }, () => 2700)), { mode: 'DEMO' });
  assert.equal(flat.rsi14, 50.0, 'Flat price series must produce neutral RSI 50.0, never 99.0');
  assert.notEqual(flat.compositeSignal, 'MULTI_INDICATOR_BULLISH');

  const up = runSpecialistEmp004('M15', mkBars(Array.from({ length: 60 }, (_, i) => 2700 + i)), { mode: 'DEMO' });
  assert.equal(up.rsi14, 100.0);

  const down = runSpecialistEmp004('M15', mkBars(Array.from({ length: 60 }, (_, i) => 2700 - i)), { mode: 'DEMO' });
  assert.equal(down.rsi14, 0.0);
});

test('ISS-012 (EMP-005): Sharpe ratio and t-statistic are mathematically distinct (t = Sharpe * sqrt(n))', () => {
  const rets = [1.0, -0.5, 1.5, 0.8, 0.2, 1.2, -0.3, 0.9, 1.1];
  const sim = {
    dataHash: 'a', configHash: 'b', outputHash: 'c', randomSeed: 1,
    initialEquity: 10000, finalEquity: 10590, totalTrades: rets.length,
    grossPnl: 650, totalSpreadCost: 30, totalSlippageCost: 20, totalCommissionCost: 10, totalSwapCost: 0,
    totalCosts: 60, netPnl: 590, maxDrawdownPct: 1.5, ambiguousIntrabarCount: 0, ruinHalted: false,
    costModel: 'REALISTIC_BROKER_SPEC_MODEL' as const, conflictPolicy: 'CONSERVATIVE_SL_FIRST' as const,
    events: [], orders: [], fills: [], positions: [], equityCurve: [],
    trades: rets.map((r, i) => ({
      tradeId: `T-${i}`, symbol: 'XAUUSD', direction: 'LONG' as const,
      entryTime: i, exitTime: i + 1, entryPrice: 2700, exitPrice: 2700 + r,
      lotQty: 0.1, grossPnl: r * 100 + 6, spreadCost: 3, slippageCost: 2, commissionCost: 1, swapCost: 0,
      netPnl: r * 100, returnPct: r, exitReason: 'TP' as const, ambiguousIntrabar: false,
    })),
  };
  const stats = computeStatisticalValidation(sim as any, 0);
  const expectedRatio = Math.sqrt(rets.length);
  assert.notEqual(stats.sharpeRatio, stats.tStatistic);
  assert.ok(Math.abs(stats.tStatistic - stats.sharpeRatio * expectedRatio) < 0.01);
});

test('ISS-012 (EMP-006): sweepFalseBreakoutRatioCi resamples instead of emitting degenerate [r, r]', () => {
  const src = readText('EMP_006_LIQUIDITY/backend_ts/validationBacktestAndReplayEngine.ts');
  assert.match(src, /sampledSweeps/);
  assert.ok(!src.includes('? sweeps.length / Math.max(1, sweeps.length + failedBreakouts.length)'), 'Constant bootstrap push must not exist');
});

test('ISS-012 (EMP-002): Capabilities are mapped independently rather than bulk-updated to PASSED', () => {
  const src = readText('server/emp002/testSuiteModule.ts');
  assert.match(src, /CAPABILITY_TEST_MAP/);
  assert.ok(!src.includes('55/55 Automated Tests Passed (TEST-001..TEST-055)'));
});

test('ISS-012 (EMP-001 & EMP-007): LOO scoring and computed lookAheadChecksPassed present', () => {
  const e1 = readText('server/emp001/multiTimeframeAndEvalModule.ts');
  assert.match(e1, /const pLoo = \(1 \+ \(bayesSuccess - y\)\) \/ \(2 \+ \(n - 1\)\);/);
  const e7 = readText('EMP_007_EXECUTION/backend/labAndValidationEngine.ts');
  assert.match(e7, /computedLookAheadChecksPassed = barsStrictlyAscending && trainValDisjoint && valOosEmbargoed;/);
  assert.match(e7, /lookAheadChecksPassed: computedLookAheadChecksPassed/);
});

// ============================
// ISS-015: JSON & Firestore Error Handling
// ============================
test('ISS-015: parseJsonSafe handles valid, empty, corrupt, null, primitives, and shape mismatches', () => {
  assert.deepEqual(parseJsonSafe<{ a: number }>('{"a":1}', { a: 0 }), { a: 1 });
  assert.deepEqual(parseJsonSafe<string[]>('["x","y"]', []), ['x', 'y']);
  assert.deepEqual(parseJsonSafe<Record<string, unknown>>('', { ok: false }), { ok: false });
  assert.deepEqual(parseJsonSafe<Record<string, unknown>>('   ', { ok: false }), { ok: false });
  assert.deepEqual(parseJsonSafe<Record<string, unknown>>('{broken json', { ok: false }), { ok: false });
  assert.deepEqual(parseJsonSafe<Record<string, unknown>>('null', { ok: false }), { ok: false });
  assert.deepEqual(parseJsonSafe<Record<string, unknown>>(null, { ok: false }), { ok: false });
  assert.deepEqual(parseJsonSafe<Record<string, unknown>>('12345', { ok: false }), { ok: false });
  assert.deepEqual(parseJsonSafe<Record<string, unknown>>('[1,2,3]', { ok: false }), { ok: false });
  assert.deepEqual(parseJsonSafe<string[]>('{"not":"array"}', []), []);
});

test('ISS-015: App workspace sync catches Firestore errors without unhandled rejection and without logging secrets', () => {
  const appSrc = readText('src/App.tsx');
  assert.match(appSrc, /syncInstitutionWorkspaceToFirestore[\s\S]{0,400}\.catch\(/);
  const fbSrc = readText('src/firebase.ts');
  assert.match(fbSrc, /export function handleFirestoreError/);
  assert.ok(!fbSrc.includes('apiKey') || !fbSrc.match(/console\.error\([\s\S]*apiKey/));
});
