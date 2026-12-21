import express from 'express';
import { GoogleGenAI } from '@google/genai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db.ts';
import { signSessionToken } from '../../auth.ts';
import { isOfflineBuildMode, setOfflineBuildMode } from '../../offlineMode.ts';
import * as connectivityProbe from '../connectivityProbeEngine.ts';
import * as freeGoldFeed from '../freeGoldFeedEngine.ts';
import {
  getAutonomousHealthAndStatus,
  runMasterAutonomousCycle,
} from '../autonomousLoopEngine.ts';
import { registerEmp010Routes } from '../emp010SessionEngine.ts';
import {
  GEMINI_FALLBACK_FLASH_MODEL,
  GEMINI_PRIMARY_FLASH_MODEL,
  generateInstitutionalGeminiContent,
  getConfiguredGeminiApiKey,
} from '../geminiEngine.ts';
import {
  GROUP2_MIND_IDS,
  runGroup2SpecialistTelemetry,
} from '../group2LiveTelemetry.ts';
import { registerEmp011Routes } from '../../../EMP_011/server/api/registerEmp011Routes.ts';
import { registerEmp012Routes } from '../../../EMP_012/services/api/registerEmp012Routes.ts';
import { registerEmp013Routes } from '../../../EMP_013/server/api/registerEmp013Routes.ts';
import { registerEmp014Routes } from '../../../EMP_014/server/api/registerEmp014Routes.ts';
import { runAll18Emp014Engines } from '../../../EMP_014/modules/registry.ts';
import { generateOptionalGeminiExplanation } from '../../../EMP_006_LIQUIDITY/backend_ts/governanceReportAndHandoffEngine.ts';
import { generateEmp007Report } from '../../../EMP_007_EXECUTION/backend/governanceReportsContracts.ts';
import { generateEmp008Report } from '../../../EMP_008_NEWS/backend/services/newsIntelligenceService.ts';
import { generateEmp009InstitutionalReport } from '../../../EMP_009/src/reporting/reportService.ts';
import { ensureEmp006Database } from '../../../EMP_006_LIQUIDITY/backend_ts/db.ts';
import { ensureEmp007Database } from '../../../EMP_007_EXECUTION/backend/db.ts';
import { listEmp007Datasets } from '../../../EMP_007_EXECUTION/backend/instrumentAndDataEngine.ts';
import {
  approveEmergencyRecovery,
  ensureEmp011Database,
  saveReportRecord,
  triggerEmergencyHalt,
} from '../../../EMP_011/database/sqliteStore.ts';
import { loadDeterministicBenchmarkDataset } from '../../../EMP_012/database/repositories/sqliteEmp012Repo.ts';
import { ensureEmp013Database } from '../../../EMP_013/repositories/sqliteEmp013Repo.ts';
import { ensureEmp015Database } from '../../../EMP_015/repositories/sqliteEmp015Repo.ts';

function getTestUser() {
  const existingUser = db
    .prepare(`SELECT id, email, full_name, role_id, status FROM users ORDER BY created_at ASC LIMIT 1`)
    .get() as { id: string; email: string; full_name: string; role_id: string; status: string } | undefined;
  if (existingUser) return { user: existingUser, created: false };
  const nowIso = new Date().toISOString();
  const roleRow = db.prepare(`SELECT id FROM roles LIMIT 1`).get() as { id: string } | undefined;
  const roleId = roleRow?.id ?? 'SUPER ADMIN';
  const u = {
    id: 'USR-G2-TEST',
    email: 'g2test@example.local',
    full_name: 'Group2 Test User',
    role_id: roleId,
    status: 'ACTIVE',
  };
  db.prepare(
    `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
     VALUES (?, ?, ?, 'hash_placeholder', ?, 'ACTIVE', ?)`
  ).run(u.id, u.email, u.full_name, u.role_id, nowIso);
  return { user: u, created: true };
}

function seedIsolatedM15Bars(count = 60) {
  const stepMs = 15 * 60 * 1000;
  const baseTs = Date.now() - (count + 2) * stepMs;
  const insBar = db.prepare(
    `INSERT OR IGNORE INTO market_data (
       symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
     ) VALUES ('XAUUSD', 'M15', ?, ?, ?, ?, ?, ?, 0.35, 'Yahoo Finance (GC=F)', 0)`
  );
  let px = 2648.0;
  for (let i = 0; i < count; i++) {
    const open = Number(px.toFixed(2));
    const close = Number((open + Math.sin(i * 0.45) * 2.3 + 0.15).toFixed(2));
    const high = Number((Math.max(open, close) + 1.3).toFixed(2));
    const low = Number((Math.min(open, close) - 1.1).toFixed(2));
    px = close;
    insBar.run(baseTs + i * stepMs, open, high, low, close, 220 + i * 2);
  }
}

describe('Second Group (EMP-006..EMP-015) — Forensic Repair & Regression Suite', () => {
  const prevApiKey = process.env.GEMINI_API_KEY;
  const prevOfflineMode = isOfflineBuildMode();

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevApiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = prevApiKey;
    }
    setOfflineBuildMode(prevOfflineMode, 'TEST_RESTORE');
  });

  it('runs all 10 Group 2 minds with truthful statuses (ACTIVE/IDLE/DEGRADED), zeroLiveExecution=true, and zero errors', () => {
    seedIsolatedM15Bars(60);
    const res = runGroup2SpecialistTelemetry({
      nowMs: Date.UTC(2026, 5, 10, 14, 0, 0),
      marketPrice: 2652.4,
      bidPrice: 2652.2,
      spreadUsd: 0.35,
      maxSpreadUsd: 1.5,
      volatilityClass: 'MEDIUM',
      atr14: 4.8,
      proposedLots: 0.05,
      persistEmp010Snapshot: false,
    });

    expect(res.zeroLiveExecution).toBe(true);
    expect(res.errorCount).toBe(0);
    for (const id of GROUP2_MIND_IDS) {
      expect(res.outcomes[id]).toBeTruthy();
      expect(res.outcomes[id].summaryText.length).toBeGreaterThan(5);
      expect(['ACTIVE', 'IDLE', 'DEGRADED']).toContain(res.outcomes[id].status);
    }

    expect(res.outcomes['EMP-006'].status).toBe('ACTIVE');
    expect(res.outcomes['EMP-007'].metrics.zeroLiveExecution).toBe(true);
    expect(res.outcomes['EMP-009'].metrics.enginesExecuted).toBe(20);
    expect(res.outcomes['EMP-010'].status).toBe('ACTIVE');
    expect(res.outcomes['EMP-010'].metrics.activeSession).toBeTruthy();
    expect(res.outcomes['EMP-013'].metrics.realTradingBlocked).toBe(true);
    expect(res.outcomes['EMP-013'].metrics.enginesCount).toBe(18);
  });

  it('forces EMP-013 to DEGRADED on open critical incident and EMP-011 to DEGRADED on active emergency halt', () => {
    ensureEmp013Database();
    ensureEmp011Database();
    const incId = `INC-G2-TEST-${Date.now()}`;
    const nowIso = new Date().toISOString();

    try {
      const incidentPayload = {
        incidentId: incId,
        orderId: null,
        engineCode: 'ENGINE_015',
        severity: 'CRITICAL',
        title: 'Unit test critical fill mismatch',
        description: 'Open critical test incident',
        status: 'OPEN',
        remediation: 'Verify fill reconciliation',
        createdAtUtc: nowIso,
      };
      db.prepare(
        `INSERT INTO emp013_incidents (
           incident_id, order_id, engine_code, severity, status, payload_json, created_at_utc
         ) VALUES (?, NULL, 'ENGINE_015', 'CRITICAL', 'OPEN', ?, ?)`
      ).run(incId, JSON.stringify(incidentPayload), nowIso);

      triggerEmergencyHalt({
        protectionLevel: 'HALT_ALL_NEW_TRADES',
        triggers: ['TEST_HALT'],
        actions: ['BLOCK_NEW_TRADES'],
        actorId: 'TEST',
        actorRole: 'CEO',
      });

      const res = runGroup2SpecialistTelemetry({
        nowMs: Date.UTC(2026, 5, 10, 14, 0, 0),
        marketPrice: 2652.4,
        spreadUsd: 0.35,
      });

      expect(res.outcomes['EMP-013'].status).toBe('DEGRADED');
      expect(Number(res.outcomes['EMP-013'].metrics.openCriticalIncidents)).toBeGreaterThanOrEqual(1);
      expect(res.outcomes['EMP-011'].status).toBe('DEGRADED');
      expect(res.outcomes['EMP-011'].metrics.halted).toBe(true);
    } finally {
      db.prepare(`DELETE FROM emp013_incidents WHERE incident_id = ?`).run(incId);
      approveEmergencyRecovery({
        actorId: 'TEST_RECOVERY',
        actorRole: 'MGR-003',
        reason: 'Restore clean state after G2 halt verification test',
        verifiedConditions: ['UNIT_TEST_CLEANUP'],
      });
    }
  });

  it('transitions EMP-015 honestly to ACTIVE when passed tests exist and to DEGRADED when a test fails', () => {
    ensureEmp015Database();
    const before = db
      .prepare(`SELECT test_id, status, evidence, duration_ms, executed_at FROM emp015_test_executions WHERE test_id = 'EMP015-TEST-01'`)
      .get() as { test_id: string; status: string; evidence: string; duration_ms: number; executed_at: string | null } | undefined;

    try {
      db.prepare(`UPDATE emp015_test_executions SET status = 'PASS', evidence = 'G2-TEST-PASS' WHERE test_id = 'EMP015-TEST-01'`).run();
      const passRes = runGroup2SpecialistTelemetry({ marketPrice: 2650, spreadUsd: 0.35 });
      expect(passRes.outcomes['EMP-015'].status).toBe('ACTIVE');
      expect(Number(passRes.outcomes['EMP-015'].metrics.passedTests)).toBeGreaterThanOrEqual(1);

      db.prepare(`UPDATE emp015_test_executions SET status = 'FAIL', evidence = 'G2-TEST-FAIL' WHERE test_id = 'EMP015-TEST-01'`).run();
      const failRes = runGroup2SpecialistTelemetry({ marketPrice: 2650, spreadUsd: 0.35 });
      expect(failRes.outcomes['EMP-015'].status).toBe('DEGRADED');
      expect(Number(failRes.outcomes['EMP-015'].metrics.failedTests)).toBeGreaterThanOrEqual(1);
    } finally {
      if (before) {
        db.prepare(
          `UPDATE emp015_test_executions SET status = ?, evidence = ?, duration_ms = ?, executed_at = ? WHERE test_id = 'EMP015-TEST-01'`
        ).run(before.status, before.evidence, before.duration_ms, before.executed_at);
      }
    }
  });

  it('validates unified Gemini engine: placeholder rejection, OFFLINE_BUILD_MODE block, retry once, and automatic model fallback', async () => {
    process.env.GEMINI_API_KEY = 'MY_GEMINI_API_KEY';
    expect(getConfiguredGeminiApiKey()).toBeNull();
    process.env.GEMINI_API_KEY = 'YOUR_GEMINI_API_KEY';
    expect(getConfiguredGeminiApiKey()).toBeNull();

    process.env.GEMINI_API_KEY = 'AIzaSyDummyValidTestKey1234567890';
    setOfflineBuildMode(true, 'USER_ADMIN');
    const offlineBlocked = await generateInstitutionalGeminiContent({ contents: 'test' });
    expect(offlineBlocked.ok).toBe(false);
    expect(offlineBlocked.offlineBlocked).toBe(true);

    setOfflineBuildMode(false, 'USER_ADMIN');
    const dummyAi = new GoogleGenAI({ apiKey: 'AIzaSyDummyValidTestKey1234567890' });
    const modelsProto = Object.getPrototypeOf(dummyAi.models) as {
      generateContentInternal: (req: { model?: string }) => Promise<{ text?: string }>;
    };
    const spy = vi.spyOn(modelsProto, 'generateContentInternal').mockImplementation(async (req: { model?: string }) => {
      if (req.model === GEMINI_PRIMARY_FLASH_MODEL) {
        throw new Error('429 RESOURCE_EXHAUSTED high demand');
      }
      return { text: 'Fallback institutional response OK' };
    });

    const out = await generateInstitutionalGeminiContent({
      contents: 'Summarize XAUUSD status',
      lowLatency: true,
    });

    expect(out.ok).toBe(true);
    expect(out.model).toBe(GEMINI_FALLBACK_FLASH_MODEL);
    expect(out.fallbackUsed).toBe(true);
    expect(out.text).toBe('Fallback institutional response OK');
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('wires all 8 Group 2 Gemini callers to unified Gemini engine respecting OFFLINE_BUILD_MODE and fallback metadata', async () => {
    process.env.GEMINI_API_KEY = 'AIzaSyDummyValidTestKey1234567890';
    setOfflineBuildMode(false, 'USER_ADMIN');

    const dummyAi = new GoogleGenAI({ apiKey: 'AIzaSyDummyValidTestKey1234567890' });
    const modelsProto = Object.getPrototypeOf(dummyAi.models) as {
      generateContentInternal: (req: { model?: string }) => Promise<{ text?: string }>;
    };
    vi.spyOn(modelsProto, 'generateContentInternal').mockImplementation(async (req: { model?: string }) => {
      if (req.model === GEMINI_PRIMARY_FLASH_MODEL) {
        throw new Error('503 UNAVAILABLE');
      }
      return {
        text: JSON.stringify({
          summary: 'Unified fallback institutional summary verified with all real metrics.',
        }),
      };
    });

    ensureEmp006Database();
    ensureEmp007Database();
    const nowIso = new Date().toISOString();
    const tmpEmp6RptId = `RPT6-G2-TEST-${Date.now()}`;
    const existingEmp7Ds = listEmp007Datasets()[0];
    const tmpEmp7DsId = existingEmp7Ds ? null : `DS7-G2-TEST-${Date.now()}`;

    const app = express();
    app.use(express.json());
    registerEmp011Routes(app);
    registerEmp012Routes(app);
    registerEmp013Routes(app);
    registerEmp014Routes(app);

    const { user, created } = getTestUser();
    const token = signSessionToken(user);
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      // 1. EMP-006 (note emp006_reports is append-only/immutable by trigger in isolated test DB)
      db.prepare(
        `INSERT INTO emp006_reports (report_id, dataset_id, timeframe, validation_run_id, model_version, report_hash, owner_uid, payload_json, created_at)
         VALUES (?, 'DS-TEST', 'M15', 'VAL-TEST', 'V1', 'hash', 'TEST', ?, ?)`
      ).run(tmpEmp6RptId, JSON.stringify({ symbol: 'XAUUSD', sweep: 'CONSOLIDATION' }), nowIso);
      const e6Exp = await generateOptionalGeminiExplanation(tmpEmp6RptId);
      expect(e6Exp.available).toBe(true);
      expect(e6Exp.model).toBe(GEMINI_FALLBACK_FLASH_MODEL);
      expect(e6Exp.fallbackUsed).toBe(true);

      // 2. EMP-007
      if (tmpEmp7DsId) {
        db.prepare(
          `INSERT INTO emp007_datasets (
             dataset_id, name, instrument, timeframe, source_type, data_class, is_synthetic_demo,
             spec_id, candle_count, start_ts, end_ts, quality_status, dataset_hash,
             normalized_version, original_file_path, storage_mode, created_by, created_at
           ) VALUES (?, 'Temp G2 Test DS', 'XAUUSD', 'M15', 'TEST', 'DEMONSTRATION', 1, NULL, 20, 1000, 2000, 'VALID', 'hash', 'v1', '/tmp/test.json', 'SQLITE', 'TEST', ?)`
        ).run(tmpEmp7DsId, nowIso);
      }
      const e7Rep = await generateEmp007Report('EXECUTION_QUALITY', existingEmp7Ds?.datasetId ?? tmpEmp7DsId!, 'TEST', 'CEO');
      expect(e7Rep.aiExplanation).toContain('Unified fallback');
      expect(e7Rep.aiExplanationStatus).toContain('GENERATED_');
      expect(e7Rep.aiExplanationStatus).not.toBe('GENERATED_GEMINI_4_HYDROGEN');

      // 3. EMP-008
      db.prepare(
        `INSERT INTO emp008_settings (key, value_json, updated_by, updated_at)
         VALUES ('emp008_gemini_explanations_enabled', 'true', 'TEST', ?)
         ON CONFLICT(key) DO UPDATE SET value_json = 'true', updated_by = 'TEST', updated_at = excluded.updated_at`
      ).run(nowIso);
      const e8Rep = await generateEmp008Report('DAILY_ECONOMIC_INTELLIGENCE', 'TEST', 'CEO');
      expect(e8Rep.aiExplanation).toContain('Unified fallback');

      // 4. EMP-009
      const e9Rep = await generateEmp009InstitutionalReport(
        { reportType: 'EXECUTIVE_MACRO_BRIEF', includeOptionalLlmSummary: true },
        'TEST',
        'CEO'
      );
      expect(e9Rep.executiveNarrative).toContain('Unified fallback');

      // 5..8 Express routes for EMP-011, EMP-012, EMP-013, EMP-014
      const emp11ReportId = `RPT11-G2-TEST-${Date.now()}`;
      saveReportRecord({
        reportId: emp11ReportId,
        reportCode: 'CAPITAL_PROTECTION',
        reportTitleEn: 'Capital Protection Report',
        reportTitleAr: 'تقرير حماية رأس المال',
        timestampUtc: nowIso,
        source: 'UNIT_TEST',
        accountSnapshotRef: 'ACC-TEST',
        brokerSpecVersion: 'V1',
        riskPolicyVersion: 'V1',
        calculationVersion: 'V1',
        findings: [{ key: 'dd', label: 'Drawdown', value: '0.5%', severity: 'INFO' }],
        warnings: [],
        limitations: [],
        evidenceReferences: ['EV-1'],
        reportHash: 'test-hash-emp011',
      } as any);
      const { dataset: emp12Ds } = loadDeterministicBenchmarkDataset('TEST');

      const explainChecks: Array<{ path: string; body: Record<string, unknown> }> = [
        { path: '/api/v1/emp011/explain', body: { reportId: emp11ReportId, language: 'ar' } },
        { path: '/api/v1/emp012/explain', body: { datasetId: emp12Ds.datasetId, focusTopic: 'VaR Verification', language: 'en' } },
        { path: '/api/v1/emp013/explain', body: { question: 'Summarize execution integrity', language: 'en' } },
        { path: '/api/v1/emp014/explain', body: { question: 'Summarize institutional audit integrity' } },
      ];

      for (const check of explainChecks) {
        const resp = await fetch(`http://127.0.0.1:${port}${check.path}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(check.body),
        });
        expect(resp.status).toBe(200);
        const json = (await resp.json()) as { model?: string; fallbackUsed?: boolean };
        expect(json.model).toBe(GEMINI_FALLBACK_FLASH_MODEL);
        expect(json.fallbackUsed).toBe(true);
      }

      // Now verify OFFLINE_BUILD_MODE blocks outbound Gemini cleanly with offlineBlocked=true
      setOfflineBuildMode(true, 'USER_ADMIN');
      for (const check of explainChecks) {
        const resp = await fetch(`http://127.0.0.1:${port}${check.path}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(check.body),
        });
        expect(resp.status).toBe(200);
        const json = (await resp.json()) as { offlineBlocked?: boolean; configured?: boolean; geminiConfigured?: boolean };
        expect(json.offlineBlocked).toBe(true);
        expect(json.configured ?? json.geminiConfigured).toBe(false);
      }
    } finally {
      server.close();
      if (created) {
        db.prepare(`DELETE FROM users WHERE id = ?`).run(user.id);
      }
    }
  });

  it('grounds EMP-014 audit engines in real inputs instead of hardcoded constants when empty', () => {
    const sweep = runAll18Emp014Engines({
      evidenceList: [],
      datasets: [],
      calculations: [],
      strategies: [],
      changes: [],
      permissionEvents: [],
      claims: [],
      findings: [],
      retests: [],
      marketAnalysis: {
        m15: { available: false, bias: 'UNAVAILABLE', barCount: 0 },
        h1: { available: false, bias: 'UNAVAILABLE', barCount: 0 },
        h4: { available: false, bias: 'UNAVAILABLE', barCount: 0 },
      },
      oosExperiments: [],
      walkForwardRuns: [],
      riskCompliance: null,
      agentRecords: [],
      decisionSummary: {
        decisionsLogged: 0,
        objectionsHandled: 0,
        rejectedOrWaitCount: 0,
        selfApprovalViolations: 0,
      },
    });

    expect(sweep.engines.ENGINE_003.validationPassed).toBe(false);
    expect(sweep.engines.ENGINE_007.validationPassed).toBe(false);
    expect((sweep.engines.ENGINE_009.metrics as { experimentsChecked: number; oosDegradationPct: null }).experimentsChecked).toBe(0);
    expect((sweep.engines.ENGINE_009.metrics as { oosDegradationPct: null }).oosDegradationPct).toBeNull();
    expect((sweep.engines.ENGINE_010.metrics as { windowsTested: number }).windowsTested).toBe(0);
    expect((sweep.engines.ENGINE_011.metrics as { audited: boolean; capitalPreservationScore: null }).audited).toBe(false);
    expect((sweep.engines.ENGINE_011.metrics as { capitalPreservationScore: null }).capitalPreservationScore).toBeNull();
    expect((sweep.engines.ENGINE_012.metrics as { agentsAudited: number }).agentsAudited).toBe(0);
    expect((sweep.engines.ENGINE_013.metrics as { decisionsLogged: number }).decisionsLogged).toBe(0);
    expect((sweep.engines.ENGINE_018.metrics as { totalFixtures: number }).totalFixtures).toBe(0);
  });

  it('serves EMP-010 GET /api/emp010/overview and POST /api/emp010/evaluate routes accurately', async () => {
    const app = express();
    app.use(express.json());
    registerEmp010Routes(app);

    const { user, created } = getTestUser();
    const token = signSessionToken(user);
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const createdSnapshotIds: string[] = [];
    try {
      const ovRes = await fetch(`http://127.0.0.1:${port}/api/emp010/overview`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(ovRes.status).toBe(200);
      const ovJson = (await ovRes.json()) as { current?: { activeSession: string }; snapshots?: unknown[] };
      expect(ovJson.current?.activeSession).toBeTruthy();
      expect(Array.isArray(ovJson.snapshots)).toBe(true);

      const evalRes = await fetch(`http://127.0.0.1:${port}/api/emp010/evaluate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          spreadUsd: 0.42,
          volatilityClass: 'NORMAL VOLATILITY',
          persistSnapshot: true,
        }),
      });
      expect(evalRes.status).toBe(200);
      const evalJson = (await evalRes.json()) as {
        evaluation?: { spreadUsd: number; activeSession: string; snapshotId?: string | null };
      };
      expect(evalJson.evaluation?.spreadUsd).toBe(0.42);
      expect(evalJson.evaluation?.activeSession).toBeTruthy();
      if (evalJson.evaluation?.snapshotId) {
        createdSnapshotIds.push(evalJson.evaluation.snapshotId);
      }
    } finally {
      server.close();
      for (const sid of createdSnapshotIds) {
        db.prepare(`DELETE FROM emp010_session_snapshots WHERE id = ?`).run(sid);
      }
      if (created) {
        db.prepare(`DELETE FROM users WHERE id = ?`).run(user.id);
      }
    }
  });

  it('runs full autonomous cycle updating BOTH group1Summary and group2Summary truthfully without breaking Group 1', async () => {
    seedIsolatedM15Bars(60);
    const nowIso = new Date().toISOString();
    const storedFallbackQuote: freeGoldFeed.LiveGoldQuote = {
      symbol: 'XAUUSD',
      bid: 2650.0,
      ask: 2650.4,
      mid: 2650.2,
      spread: 0.4,
      last: 2650.2,
      open: 2648.0,
      high: 2653.0,
      low: 2646.0,
      previousClose: 2647.0,
      change: 3.2,
      changePct: 0.12,
      timestamp: nowIso,
      latencyMs: 10,
      dataSource: 'Stored DB Fallback',
      keySource: 'STORED_DB_FALLBACK',
      cached: true,
      isLive: false,
      isStoredFallback: true,
      ageSeconds: 1,
      staleReason: 'STORED_DB_FALLBACK',
    };

    vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue(storedFallbackQuote);
    vi.spyOn(freeGoldFeed, 'syncFreeGoldCandlesToDb').mockResolvedValue({
      connected: true,
      timeframe: 'M15',
      candlesImported: 0,
      latestPrice: 2650.2,
      changePct: 0.12,
      dataSource: 'MockTestFeed',
      latencyMs: 5,
    });
    vi.spyOn(connectivityProbe, 'runFullConnectivityProbe').mockResolvedValue(
      db.prepare(`SELECT * FROM connectivity_checks ORDER BY service_key ASC`).all() as any
    );

    const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(cycle.status).toBe('COMPLETED');

    const health = getAutonomousHealthAndStatus() as unknown as {
      group1Summary?: { activeCount: number; totalCount: number; statuses: Record<string, string> };
      group2Summary?: {
        activeCount: number;
        idleCount: number;
        degradedCount: number;
        errorCount: number;
        totalCount: number;
        zeroLiveExecution: boolean;
        statuses: Record<string, string>;
      };
    };

    expect(health.group1Summary?.totalCount).toBe(10);
    expect(health.group1Summary?.activeCount).toBe(10);

    expect(health.group2Summary).toBeTruthy();
    expect(health.group2Summary?.totalCount).toBe(10);
    expect(health.group2Summary?.zeroLiveExecution).toBe(true);
    expect(health.group2Summary?.errorCount).toBe(0);

    for (const id of GROUP2_MIND_IDS) {
      const row = db.prepare(`SELECT status, last_task FROM agents WHERE id = ?`).get(id) as {
        status: string;
        last_task: string;
      };
      expect(row.status).toBe(health.group2Summary?.statuses[id]);
      expect(row.last_task.length).toBeGreaterThan(5);
    }
  });
});
