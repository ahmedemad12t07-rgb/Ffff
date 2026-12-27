import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import { runFullConnectivityProbe } from '../connectivityProbeEngine.ts';
import { derivEngine } from '../derivEngine.ts';
import { evaluateSessionAndLiquidityConditions } from '../emp010SessionEngine.ts';
import * as freeGoldFeed from '../freeGoldFeedEngine.ts';
import * as geminiEngine from '../geminiEngine.ts';
import { runGroup2SpecialistTelemetry } from '../group2LiveTelemetry.ts';
import { getMgr1DashboardState } from '../marketIntelligenceEngine.ts';
import { mt5BridgeEngine } from '../mt5BridgeEngine.ts';
import { getMgr3CommandCenterState } from '../riskDirectorEngine.ts';
import * as emp008Adapters from '../../../EMP_008_NEWS/backend/adapters/sourceAdapters.ts';
import * as emp009Adapters from '../../../EMP_009/src/adapters/macroAdapters.ts';

function stubExternalProbes(): void {
  vi.spyOn(geminiEngine, 'probeGeminiConnectivity').mockResolvedValue({
    configured: false,
    connected: false,
    status: 'NOT_CONFIGURED',
    message: 'test',
  } as any);
  vi.spyOn(freeGoldFeed, 'probeFreeMarketConnectivity').mockResolvedValue({ connected: true } as any);
  vi.spyOn(derivEngine, 'fetchLivePublicQuote').mockRejectedValue(new Error('standby'));
  vi.spyOn(emp008Adapters, 'probeEmp008SourceAdapter').mockResolvedValue({
    providerId: 'FED',
    evaluatedStatus: 'DISCONNECTED',
  } as any);
  vi.spyOn(emp009Adapters, 'ingestPublicLiveObservations').mockResolvedValue({
    syncedSources: [],
    ingestedObservations: [],
  } as any);
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline test'));
}

describe('Phase 0 — Governance & Diagnostic Repairs (R-01 to R-04)', () => {
  const prevMt5Url = process.env.MT5_BRIDGE_URL;
  const prevMt5Token = process.env.MT5_BRIDGE_TOKEN;
  const prevDerivToken = process.env.DERIV_API_TOKEN;
  const prevDerivWs = process.env.DERIV_WS_URL;
  const prevBrokerUrl = process.env.BROKER_API_URL;
  const prevLiveExec = process.env.LIVE_EXECUTION_ENABLED;

  beforeEach(() => {
    initDatabase();
    vi.restoreAllMocks();
    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('broker_mode', '"DISABLED_NO_LIVE_TRADING"', 'TEST', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = '"DISABLED_NO_LIVE_TRADING"'`
    ).run(new Date().toISOString());
    db.prepare(`DELETE FROM institution_settings WHERE key IN ('MT5_BRIDGE_URL', 'mt5_bridge_url')`).run();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevMt5Url === undefined) delete process.env.MT5_BRIDGE_URL;
    else process.env.MT5_BRIDGE_URL = prevMt5Url;
    if (prevMt5Token === undefined) delete process.env.MT5_BRIDGE_TOKEN;
    else process.env.MT5_BRIDGE_TOKEN = prevMt5Token;
    if (prevDerivToken === undefined) delete process.env.DERIV_API_TOKEN;
    else process.env.DERIV_API_TOKEN = prevDerivToken;
    if (prevDerivWs === undefined) delete process.env.DERIV_WS_URL;
    else process.env.DERIV_WS_URL = prevDerivWs;
    if (prevBrokerUrl === undefined) delete process.env.BROKER_API_URL;
    else process.env.BROKER_API_URL = prevBrokerUrl;
    if (prevLiveExec === undefined) delete process.env.LIVE_EXECUTION_ENABLED;
    else process.env.LIVE_EXECUTION_ENABLED = prevLiveExec;
  });

  it('R-01: reports mt5_bridge as NOT_CONFIGURED when URL unset and DISABLED when broker_mode=DISABLED or token unset', async () => {
    stubExternalProbes();
    delete process.env.MT5_BRIDGE_URL;
    delete process.env.MT5_BRIDGE_TOKEN;

    const unsetChecks = (await runFullConnectivityProbe('CEO-001', 'CEO', { skipAuditLog: true })) as Array<{
      service_key: string;
      connection_status: string;
      health_status: string;
      last_successful_check: string | null;
    }>;
    const mt5Unset = unsetChecks.find((c) => c.service_key === 'mt5_bridge');
    expect(mt5Unset?.connection_status).toBe('NOT_CONFIGURED');
    expect(mt5Unset?.health_status).toBe('UNCONFIGURED');
    expect(mt5Unset?.last_successful_check).toBeNull();
    expect(mt5BridgeEngine.getStatus().connected).toBe(false);

    // Even when URL is set, DISABLED_NO_LIVE_TRADING / missing token MUST NEVER yield CONNECTED
    process.env.MT5_BRIDGE_URL = 'https://mt5-bridge.example.com';
    const disabledTest = await mt5BridgeEngine.testConnection();
    expect(disabledTest.success).toBe(false);
    expect(disabledTest.error).toContain('MT5_BRIDGE_DISABLED');
    expect(mt5BridgeEngine.getStatus().connected).toBe(false);

    const disabledChecks = (await runFullConnectivityProbe('CEO-001', 'CEO', { skipAuditLog: true })) as Array<{
      service_key: string;
      connection_status: string;
      health_status: string;
      last_successful_check: string | null;
    }>;
    const mt5Disabled = disabledChecks.find((c) => c.service_key === 'mt5_bridge');
    expect(mt5Disabled?.connection_status).toBe('DISABLED');
    expect(mt5Disabled?.health_status).toBe('DISABLED');
    expect(mt5Disabled?.last_successful_check).toBeNull();

    // Free gold quote sync MUST NOT flip mt5_bridge to CONNECTED
    vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue({
      symbol: 'XAUUSD',
      bid: 3636.6,
      ask: 3636.8,
      mid: 3636.7,
      spread: 0.2,
      spreadReported: true,
      last: 3636.7,
      open: 3636.7,
      high: 3637,
      low: 3636,
      previousClose: 3636,
      change: 0.7,
      changePct: 0.02,
      timestamp: new Date().toISOString(),
      latencyMs: 12,
      dataSource: 'biquote.io (XAUUSD)',
      keySource: 'YAHOO_BIQUOTE_FREE',
      cached: false,
      isLive: true,
      isStoredFallback: false,
    });
    const quoteRes = await mt5BridgeEngine.fetchGoldQuote('XAUUSD', 'TEST', 'TEST');
    expect(quoteRes.success).toBe(true);
    const mt5AfterQuote = db
      .prepare(`SELECT connection_status FROM connectivity_checks WHERE service_key = 'mt5_bridge'`)
      .get() as { connection_status: string };
    expect(mt5AfterQuote.connection_status).toBe('DISABLED');
    expect(mt5BridgeEngine.getStatus().connected).toBe(false);
  });

  it('R-02: stops broker_api legacy HTTP 530 error under disabled governance and flags legacy ws.derivws.com as DEPRECATED', async () => {
    stubExternalProbes();
    process.env.DERIV_API_TOKEN = 'test-token-not-used';
    process.env.DERIV_WS_URL = 'wss://ws.derivws.com/websockets/v3?app_id=1089';
    process.env.BROKER_API_URL = 'wss://ws.derivws.com/websockets/v3?app_id=1089';

    expect(derivEngine.isLegacyRetiredWsUrl(process.env.DERIV_WS_URL)).toBe(true);
    const authSpy = vi.spyOn(derivEngine, 'authorize');

    const checks = (await runFullConnectivityProbe('CEO-001', 'CEO', { skipAuditLog: true })) as Array<{
      service_key: string;
      connection_status: string;
      health_status: string;
      data_freshness: string;
      last_error: string | null;
    }>;
    expect(authSpy).not.toHaveBeenCalled();

    const broker = checks.find((c) => c.service_key === 'broker_api');
    expect(broker?.connection_status).toBe('DISABLED');
    expect(broker?.health_status).toBe('DISABLED');
    expect(broker?.data_freshness).toBe('BROKER_DISABLED_LEGACY_URL');
    expect(String(broker?.last_error || '')).toContain('ws.derivws.com');

    // Direct authorize() call against legacy retired host fails cleanly with DEPRECATED without hitting Cloudflare 530
    authSpy.mockRestore();
    const res = await derivEngine.authorize('DUMMY_TOKEN', 'wss://ws.derivws.com/websockets/v3?app_id=1089');
    expect(res.success).toBe(false);
    expect(String(res.error || '')).toContain('LEGACY_DERIV_WS_RETIRED');
    const brokerAfter = db
      .prepare(`SELECT connection_status, health_status, data_freshness FROM connectivity_checks WHERE service_key = 'broker_api'`)
      .get() as { connection_status: string; health_status: string; data_freshness: string };
    expect(brokerAfter.connection_status).toBe('DEPRECATED');
    expect(brokerAfter.data_freshness).toBe('LEGACY_ENDPOINT_RETIRED');
  });

  it('R-03: never substitutes 0.35 for missing spread and forces EMP-007/EMP-010 to respect UNAVAILABLE', () => {
    const openSessionMs = Date.UTC(2026, 5, 10, 14, 0, 0); // Wed 14:00 UTC (London/NY overlap)

    const resUnavail = runGroup2SpecialistTelemetry({
      nowMs: openSessionMs,
      marketPrice: 3636.7,
      bidPrice: 0,
      spreadUsd: undefined,
      spreadReported: false,
      maxSpreadUsd: 1.5,
      volatilityClass: 'MEDIUM',
      atr14: 4.5,
      proposedLots: 0.05,
      persistEmp010Snapshot: false,
    });

    expect(resUnavail.outcomes['EMP-007'].status).toBe('IDLE');
    expect(resUnavail.outcomes['EMP-007'].metrics.spreadStatus).toBe('UNAVAILABLE');
    expect(resUnavail.outcomes['EMP-007'].metrics.spreadUsd).toBeNull();
    expect(resUnavail.outcomes['EMP-007'].metrics.spreadCostUsd).toBeNull();

    expect(resUnavail.outcomes['EMP-010'].status).toBe('IDLE');
    expect(resUnavail.outcomes['EMP-010'].metrics.spreadStatus).toBe('UNAVAILABLE');
    expect(resUnavail.outcomes['EMP-010'].metrics.spreadUsd).toBeNull();
    expect(resUnavail.outcomes['EMP-010'].metrics.tradeEligibility).toBe('BLOCKED');

    // Direct EMP-010 call with spreadReported=false MUST NOT pull stale stored quote spread or return ALLOW
    const emp10Unavail = evaluateSessionAndLiquidityConditions({
      nowMs: openSessionMs,
      spreadUsd: null,
      spreadReported: false,
      persistSnapshot: false,
    });
    expect(emp10Unavail.spreadStatus).toBe('UNAVAILABLE');
    expect(emp10Unavail.spreadUsd).toBeNull();
    expect(emp10Unavail.tradeEligibility).toBe('BLOCKED');
    expect(emp10Unavail.sizeMultiplier).toBe(0);

    // Valid real spread still executes cleanly (autonomous cycle compatibility check)
    const resAvail = runGroup2SpecialistTelemetry({
      nowMs: openSessionMs,
      marketPrice: 3636.7,
      bidPrice: 3636.58,
      spreadUsd: 0.24,
      spreadReported: true,
      maxSpreadUsd: 1.5,
      volatilityClass: 'MEDIUM',
      atr14: 4.5,
      proposedLots: 0.05,
      persistEmp010Snapshot: false,
    });
    expect(resAvail.outcomes['EMP-007'].status).toBe('ACTIVE');
    expect(resAvail.outcomes['EMP-007'].metrics.spreadStatus).toBe('AVAILABLE');
    expect(resAvail.outcomes['EMP-007'].metrics.spreadUsd).toBe(0.24);
    expect(resAvail.outcomes['EMP-010'].status).toBe('ACTIVE');
    expect(resAvail.outcomes['EMP-010'].metrics.spreadStatus).toBe('AVAILABLE');
    expect(resAvail.outcomes['EMP-010'].metrics.spreadUsd).toBe(0.24);
  });

  it('R-04: reconciles single-supervisor ownership in mgr1_specialists and links MGR-003 canonically to EMP-011/012/013', () => {
    // 1. Check authoritative agents table has single supervisor per specialist
    const agents = db
      .prepare(`SELECT id, supervisor_id, status FROM agents WHERE id LIKE 'EMP-%' ORDER BY id`)
      .all() as Array<{ id: string; supervisor_id: string | null; status: string }>;
    expect(agents.length).toBe(15);
    expect(agents.every((a) => Boolean(a.supervisor_id))).toBe(true);
    expect(agents.find((a) => a.id === 'EMP-006')?.supervisor_id).toBe('MGR-002');
    expect(agents.find((a) => a.id === 'EMP-010')?.supervisor_id).toBe('MGR-002');

    // 2. Check mgr1_specialists preserves all 8 rows but classifies EMP-006 & EMP-010 as CROSS_DEPT_INPUT -> MGR-002
    const m1Rows = db
      .prepare(`SELECT specialist_id, supervisor_id, ownership_type FROM mgr1_specialists ORDER BY specialist_id`)
      .all() as Array<{ specialist_id: string; supervisor_id: string | null; ownership_type: string }>;
    expect(m1Rows.length).toBe(8);
    for (const r of m1Rows) {
      const authAgent = agents.find((a) => a.id === r.specialist_id);
      expect(r.supervisor_id).toBe(authAgent?.supervisor_id);
      if (r.specialist_id === 'EMP-006' || r.specialist_id === 'EMP-010') {
        expect(r.ownership_type).toBe('CROSS_DEPT_INPUT');
        expect(r.supervisor_id).toBe('MGR-002');
      } else {
        expect(r.ownership_type).toBe('DIRECT_REPORT');
        expect(r.supervisor_id).toBe('MGR-001');
      }
    }

    const m1State = getMgr1DashboardState() as {
      directReports: Array<{ id: string }>;
      crossDepartmentInputs: Array<{ specialist_id: string }>;
    };
    expect(m1State.directReports.map((d) => d.id)).toEqual([
      'EMP-001',
      'EMP-002',
      'EMP-003',
      'EMP-004',
      'EMP-008',
      'EMP-009',
    ]);
    expect(m1State.crossDepartmentInputs.map((c) => c.specialist_id)).toEqual(['EMP-006', 'EMP-010']);

    // 3. Check mgr3_specialists preserves EMP-RISK-001..005 linked via agent_id AND includes canonical EMP-011/012/013
    const m3Rows = db
      .prepare(`SELECT specialist_id, agent_id, supervisor_id, record_type FROM mgr3_specialists ORDER BY specialist_id`)
      .all() as Array<{ specialist_id: string; agent_id: string | null; supervisor_id: string | null; record_type: string }>;
    const legacyRows = m3Rows.filter((r) => r.record_type === 'LEGACY_FUNCTIONAL_ROLE');
    const canonicalRows = m3Rows.filter((r) => r.record_type === 'CANONICAL_AGENT');
    expect(legacyRows.length).toBe(5);
    expect(legacyRows.every((r) => r.supervisor_id === 'MGR-003' && ['EMP-011', 'EMP-012', 'EMP-013'].includes(String(r.agent_id)))).toBe(true);
    expect(canonicalRows.map((r) => r.specialist_id)).toEqual(['EMP-011', 'EMP-012', 'EMP-013']);

    const m3State = getMgr3CommandCenterState() as { directReports: Array<{ id: string; status: string }> };
    expect(m3State.directReports.map((d) => d.id)).toEqual(['EMP-011', 'EMP-012', 'EMP-013']);

    // 4. Governance & safety guards unchanged
    expect(process.env.LIVE_EXECUTION_ENABLED).toBeUndefined();
    const emp12 = agents.find((a) => a.id === 'EMP-012');
    const emp15 = agents.find((a) => a.id === 'EMP-015');
    expect(emp12?.status).toBe('IDLE');
    expect(emp15?.status).toBe('IDLE');
    const brokerSetting = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'broker_mode'`)
      .get() as { value_json: string };
    expect(JSON.parse(brokerSetting.value_json)).toBe('DISABLED_NO_LIVE_TRADING');
  });
});
