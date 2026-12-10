import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest, getSessionToken } from '../../src/lib/api';
import { testFirestoreConnection } from '../../src/firebase';
import {
  EMP006_SCREENS,
  type Emp006AnalysisPayload,
  type Emp006BacktestResult,
  type Emp006LiquidityEvent,
  type Emp006MtfAlignmentReport,
  type Emp006OverviewPayload,
  type Emp006ReplayFrame,
  type Emp006ReportRecord,
  type Emp006ScreenId,
  type Emp006TestSuiteSummary,
  type Emp006Timeframe,
  type Emp006ValidationRun,
} from './Emp006Types';
import { Emp006ViewsPrimary } from './Emp006ViewsPrimary';
import { Emp006ViewsSecondary } from './Emp006ViewsSecondary';

export const Emp006Workbench: React.FC = () => {
  const [screen, setScreen] = useState<Emp006ScreenId>('S01_OVERVIEW');
  const [overview, setOverview] = useState<Emp006OverviewPayload | null>(null);
  const [selectedDatasetId, setSelectedDatasetId] = useState('');
  const [analysis, setAnalysis] = useState<Emp006AnalysisPayload | null>(null);
  const [validationRun, setValidationRun] = useState<Emp006ValidationRun | null>(null);
  const [backtestResult, setBacktestResult] = useState<Emp006BacktestResult | null>(null);
  const [mtfReport, setMtfReport] = useState<Emp006MtfAlignmentReport | null>(null);
  const [replayFrame, setReplayFrame] = useState<Emp006ReplayFrame | null>(null);
  const [reports, setReports] = useState<Emp006ReportRecord[]>([]);
  const [testSummary, setTestSummary] = useState<Emp006TestSuiteSummary | null>(null);
  const [auditState, setAuditState] = useState<{
    chain: { valid: boolean; totalRecords: number };
    logs: Array<Record<string, unknown>>;
    failures: Array<Record<string, unknown>>;
  } | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [timeframeFilter, setTimeframeFilter] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [firestoreStatus, setFirestoreStatus] = useState('Not probed yet');
  const [forbiddenTradeMsg, setForbiddenTradeMsg] = useState<string | null>(null);
  const [geminiNarrative, setGeminiNarrative] = useState<string | null>(null);
  const [contractPreview, setContractPreview] = useState<string | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<Emp006LiquidityEvent | null>(null);

  const refreshOverview = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [ov, rp, val, aud] = await Promise.all([
        apiRequest<Emp006OverviewPayload>('/api/emp006/overview'),
        apiRequest<{ reports: Emp006ReportRecord[] }>('/api/emp006/reports'),
        apiRequest<{ runs: Emp006ValidationRun[] }>('/api/emp006/validations'),
        apiRequest<{ chain: { valid: boolean; totalRecords: number }; logs: Array<Record<string, unknown>>; failures: Array<Record<string, unknown>> }>('/api/emp006/audit'),
      ]);
      setOverview(ov);
      setReports(rp.reports);
      if (val.runs.length > 0) setValidationRun(val.runs[0]);
      setAuditState(aud);
      if (!selectedDatasetId && ov.datasets.length > 0) {
        setSelectedDatasetId(ov.datasets[0].datasetId);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed loading EMP-006 overview');
    } finally {
      setLoading(false);
    }
  }, [selectedDatasetId]);

  useEffect(() => {
    refreshOverview();
  }, [refreshOverview]);

  const loadAnalysisForDataset = useCallback(async (dsId: string, runFresh = false) => {
    if (!dsId) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<Emp006AnalysisPayload>(
        `/api/emp006/analyze/${dsId}`,
        runFresh ? { method: 'POST', body: JSON.stringify({}) } : undefined
      );
      setAnalysis(res);
      setStatusMsg(`Loaded ${res.levels.length} levels & ${res.events.length} events for ${dsId}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Analysis failed');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedDatasetId && (!analysis || analysis.datasetId !== selectedDatasetId)) {
      loadAnalysisForDataset(selectedDatasetId, false);
    }
  }, [selectedDatasetId, analysis, loadAnalysisForDataset]);

  const handleGenerateDemo = async (tf: Emp006Timeframe) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const created = await apiRequest<{ dataset: { datasetId: string } }>('/api/emp006/datasets/demo', {
        method: 'POST',
        body: JSON.stringify({ timeframe: tf, barsCount: 140, seedTag: `UI_${tf}` }),
      });
      setSelectedDatasetId(created.dataset.datasetId);
      await refreshOverview();
      await loadAnalysisForDataset(created.dataset.datasetId, true);
      setStatusMsg(`SYNTHETIC DEMO DATA generated (${created.dataset.datasetId})`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Demo generation failed');
    } finally {
      setLoading(false);
    }
  };

  const handleIngestCsv = async (name: string, tf: Emp006Timeframe, csvText: string, mapping: Record<string, string>) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ dataset: { datasetId: string; qualityStatus: string }; duplicateOfDatasetId: string | null }>(
        '/api/emp006/datasets/ingest',
        {
          method: 'POST',
          body: JSON.stringify({ name, timeframe: tf, sourceType: 'HISTORICAL_CSV', csvText, mapping }),
        }
      );
      setSelectedDatasetId(res.dataset.datasetId);
      await refreshOverview();
      if (res.dataset.qualityStatus !== 'BLOCKED') {
        await loadAnalysisForDataset(res.dataset.datasetId, true);
      }
      setStatusMsg(
        res.duplicateOfDatasetId
          ? `Idempotent duplicate matched ${res.duplicateOfDatasetId}`
          : `Ingested CSV ${res.dataset.datasetId} (quality=${res.dataset.qualityStatus})`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'CSV ingest error');
    } finally {
      setLoading(false);
    }
  };

  const handleTestFirestore = async () => {
    const res = await testFirestoreConnection();
    setFirestoreStatus(`${res.connected ? 'REACHABLE' : 'OFFLINE'} · ${res.projectId} / ${res.databaseId} (${res.message})`);
  };

  const handleForbiddenTrade = async () => {
    try {
      await apiRequest('/api/emp006/execute-order', {
        method: 'POST',
        body: JSON.stringify({ symbol: 'XAUUSD', side: 'BUY', lots: 1.0 }),
      });
    } catch (err) {
      setForbiddenTradeMsg(`HTTP 403 ENFORCED: ${err instanceof Error ? err.message : 'EMP006_NO_LIVE_TRADING_AUTHORITY'}`);
    }
  };

  const downloadBinaryEndpoint = async (url: string, filename: string) => {
    const token = getSessionToken();
    const resp = await fetch(url, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!resp.ok) {
      setErrorMsg(`Export failed: HTTP ${resp.status}`);
      return;
    }
    const blob = await resp.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objUrl);
  };

  const activeDsMeta = overview?.datasets.find((d) => d.datasetId === selectedDatasetId);
  const filteredDatasets = (overview?.datasets ?? []).filter((d) => timeframeFilter === 'ALL' || d.timeframe === timeframeFilter);
  const secondaryIds: Emp006ScreenId[] = [
    'S14_MFE_MAE', 'S15_HYPOTHESES', 'S16_MTF_ALIGNMENT', 'S17_MTF_CONFLICTS',
    'S18_SPREAD_MICRO', 'S19_COMEX_ORDERBOOK', 'S20_BASELINES', 'S21_CALIBRATION_CI',
    'S22_SPLITS_DRIFT', 'S23_REPLAY_DEBUGGER', 'S24_RESEARCH_BACKTEST',
    'S25_REPORTS_CONTRACTS', 'S26_GOVERNANCE_TESTS',
  ];
  const isSecondary = secondaryIds.includes(screen);

  return (
    <div className="space-y-4">
      {/* Top Institutional Mandate Header */}
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-en text-lg font-bold text-[#F4D675]">EMP-006 · TITAN LIQUIDITY SUPREME</h1>
              <span className="text-xs text-[#9298A5]">· XAUUSD · H4 / H1 / M15</span>
            </div>
            <p className="mt-0.5 text-xs text-[#9298A5]">
              Institutional Liquidity & Market Behavior Intelligence Workbench (Zero Real-Money Trading Authority)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={timeframeFilter}
              onChange={(e) => setTimeframeFilter(e.target.value)}
              className="rounded border border-[#292E38] bg-[#0B0D12] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
            >
              <option value="ALL">All TFs</option>
              <option value="M15">M15</option>
              <option value="H1">H1</option>
              <option value="H4">H4</option>
            </select>
            <select
              value={selectedDatasetId}
              onChange={(e) => setSelectedDatasetId(e.target.value)}
              className="max-w-[240px] rounded border border-[#292E38] bg-[#0B0D12] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
            >
              <option value="">-- Select XAUUSD Dataset --</option>
              {filteredDatasets.map((ds) => (
                <option key={ds.datasetId} value={ds.datasetId}>
                  [{ds.timeframe}] {ds.name.slice(0, 32)}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!selectedDatasetId || loading}
              onClick={() => loadAnalysisForDataset(selectedDatasetId, true)}
              className="rounded bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              Run Units 01–05
            </button>
          </div>
        </div>

        {/* Strict Demo Data & Offline Mode Banner */}
        {activeDsMeta?.isSyntheticDemo && (
          <div className="mt-3 rounded border border-[#F2A93B]/60 bg-[#F2A93B]/10 px-3 py-2 text-xs font-semibold text-[#F2A93B]">
            SYNTHETIC DEMO DATA ACTIVE ({activeDsMeta.datasetId}) — Strictly isolated from real-world XAUUSD market records.
          </div>
        )}

        {/* Filter Bar */}
        <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-4" dir="ltr">
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search levels, events, types, notes..."
            className="md:col-span-2 rounded border border-[#292E38] bg-[#0B0D12] px-3 py-1.5 text-xs text-[#F5F5F5]"
          />
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            aria-label="Date from"
            className="rounded border border-[#292E38] bg-[#0B0D12] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
          />
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            aria-label="Date to"
            className="rounded border border-[#292E38] bg-[#0B0D12] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
          />
        </div>

        {/* Status Feedback */}
        {(loading || errorMsg || statusMsg) && (
          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs" dir="ltr">
            {loading && <span className="text-[#F4D675]">Executing deterministic compute...</span>}
            {errorMsg && <span className="text-[#E34D59]">{errorMsg}</span>}
            {statusMsg && !errorMsg && <span className="text-[#20B486]">{statusMsg}</span>}
          </div>
        )}
      </div>

      {/* 26-Screen Navigation Matrix */}
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
        <div className="flex flex-wrap gap-1.5" dir="ltr">
          {EMP006_SCREENS.map((s) => {
            const active = screen === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setScreen(s.id)}
                className={`rounded px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[#D4AF37] text-[#08090D]'
                    : 'border border-[#292E38] bg-[#0B0D12] text-[#9298A5] hover:text-[#F5F5F5]'
                }`}
              >
                {s.code} · {s.title}
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Screen Viewport */}
      {!isSecondary ? (
        <Emp006ViewsPrimary
          screen={screen}
          overview={overview}
          analysis={analysis}
          selectedDatasetId={selectedDatasetId}
          searchQuery={searchQuery}
          timeframeFilter={timeframeFilter}
          dateFrom={dateFrom}
          dateTo={dateTo}
          onGenerateDemo={handleGenerateDemo}
          onIngestCsv={handleIngestCsv}
          onTestFirestore={handleTestFirestore}
          firestoreStatus={firestoreStatus}
          onAttemptForbiddenTrade={handleForbiddenTrade}
          forbiddenTradeMsg={forbiddenTradeMsg}
          onSelectEvent={setSelectedEvent}
        />
      ) : (
        <Emp006ViewsSecondary
          screen={screen}
          overview={overview}
          analysis={analysis}
          validationRun={validationRun}
          backtestResult={backtestResult}
          mtfReport={mtfReport}
          replayFrame={replayFrame}
          reports={reports}
          testSummary={testSummary}
          auditState={auditState}
          onRunValidation={async () => {
            if (!selectedDatasetId) return;
            setLoading(true);
            try {
              const run = await apiRequest<Emp006ValidationRun>(`/api/emp006/validate/${selectedDatasetId}`, {
                method: 'POST',
                body: JSON.stringify({ mode: 'ONLINE' }),
              });
              setValidationRun(run);
              setStatusMsg(`Validation completed: ${run.runId} (ZeroLookahead=${run.lookaheadAudit.zeroLookaheadViolations})`);
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'Validation error');
            } finally {
              setLoading(false);
            }
          }}
          onRunBacktest={async () => {
            if (!selectedDatasetId) return;
            setLoading(true);
            try {
              const bt = await apiRequest<Emp006BacktestResult>(`/api/emp006/backtest/${selectedDatasetId}`, {
                method: 'POST',
                body: JSON.stringify({ mode: 'QUANTITATIVE_BACKTEST' }),
              });
              setBacktestResult(bt);
              setStatusMsg(`Research backtest finished: ${bt.totalSimulatedSetups} simulated setups`);
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'Backtest error');
            } finally {
              setLoading(false);
            }
          }}
          onRunMtfAlign={async () => {
            const dsList = overview?.datasets ?? [];
            const h4 = dsList.find((d) => d.timeframe === 'H4')?.datasetId;
            const h1 = dsList.find((d) => d.timeframe === 'H1')?.datasetId;
            const m15 = dsList.find((d) => d.timeframe === 'M15')?.datasetId || selectedDatasetId;
            setLoading(true);
            try {
              const res = await apiRequest<Emp006MtfAlignmentReport>('/api/emp006/mtf/align', {
                method: 'POST',
                body: JSON.stringify({ h4DatasetId: h4, h1DatasetId: h1, m15DatasetId: m15 }),
              });
              setMtfReport(res);
              setStatusMsg(`MTF alignment complete: ${res.deduplicatedLiquidityCount} deduplicated pools`);
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'MTF error');
            } finally {
              setLoading(false);
            }
          }}
          onRunReplay={async (cursor, mode) => {
            if (!selectedDatasetId) return;
            try {
              const frame = await apiRequest<Emp006ReplayFrame>(`/api/emp006/replay/${selectedDatasetId}`, {
                method: 'POST',
                body: JSON.stringify({ cursorBarIndex: cursor, mode }),
              });
              setReplayFrame(frame);
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'Replay error');
            }
          }}
          onGenerateReport={async () => {
            if (!selectedDatasetId) return;
            setLoading(true);
            try {
              const rpt = await apiRequest<Emp006ReportRecord>(`/api/emp006/reports/${selectedDatasetId}`, { method: 'POST' });
              setReports((prev) => [rpt, ...prev]);
              setStatusMsg(`Generated 15-section report ${rpt.reportId}`);
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'Report generation error');
            } finally {
              setLoading(false);
            }
          }}
          onDownloadReportCsv={(id) => downloadBinaryEndpoint(`/api/emp006/reports/${id}/export/csv`, `${id}.csv`)}
          onDownloadReportPdf={(id) => downloadBinaryEndpoint(`/api/emp006/reports/${id}/export/pdf`, `${id}.pdf`)}
          onExplainReport={async (id) => {
            try {
              const res = await apiRequest<{ status: string; narrative: string }>(`/api/emp006/reports/${id}/explain`, { method: 'POST' });
              setGeminiNarrative(`[${res.status}] ${res.narrative}`);
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'Summary request error');
            }
          }}
          geminiNarrative={geminiNarrative}
          onDispatchContract={async (target) => {
            if (!selectedDatasetId) return;
            try {
              const pkt = await apiRequest<Record<string, unknown>>('/api/emp006/contracts/dispatch', {
                method: 'POST',
                body: JSON.stringify({ targetEmployee: target, datasetId: selectedDatasetId }),
              });
              setContractPreview(JSON.stringify(pkt, null, 2));
              setStatusMsg(`Dispatched signed contract to ${target}`);
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'Contract dispatch failed');
            }
          }}
          contractPacketPreview={contractPreview}
          onProposeVersion={async (versionId, changeReason, alphaAtr) => {
            try {
              await apiRequest('/api/emp006/versions', {
                method: 'POST',
                body: JSON.stringify({ versionId, changeReason, overrides: { equalLevels: { alphaAtr } } }),
              });
              await refreshOverview();
              setStatusMsg(`Proposed model version ${versionId} (PENDING_AUDIT)`);
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'Proposal failed');
            }
          }}
          onReviewVersion={async (versionId, decision) => {
            try {
              await apiRequest(`/api/emp006/versions/${versionId}/review`, {
                method: 'POST',
                body: JSON.stringify({ decision, reviewNotes: `UI audit ${decision}` }),
              });
              await refreshOverview();
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'Audit review rejected');
            }
          }}
          onRunTests58={async () => {
            setLoading(true);
            try {
              const summary = await apiRequest<Emp006TestSuiteSummary>('/api/emp006/tests/run', { method: 'POST' });
              setTestSummary(summary);
              setStatusMsg(`58-Test Suite Completed: ${summary.passed}/${summary.total} PASS`);
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'Test runner error');
            } finally {
              setLoading(false);
            }
          }}
        />
      )}

      {/* Selected Event State Transition Inspector */}
      {selectedEvent && (
        <div className="rounded-lg border border-[#D4AF37]/60 bg-[#11141B] p-4 text-xs" dir="ltr">
          <div className="flex items-center justify-between">
            <span className="font-bold text-[#F4D675]">Event Inspector · {selectedEvent.eventId} ({selectedEvent.eventCategory})</span>
            <button type="button" onClick={() => setSelectedEvent(null)} className="text-[#9298A5] hover:text-[#F5F5F5]">Close</button>
          </div>
          <div className="mt-2 space-y-1 text-[#9298A5]">
            <div>State: {selectedEvent.state} · Normalized Depth: {selectedEvent.normalizedDepth} ATR · Basis: {selectedEvent.priceBasis}</div>
            {selectedEvent.transitions.map((t) => (
              <div key={t.transitionId} className="font-mono-num">
                [{t.timestampIso}] {t.fromState ?? 'INIT'} → {t.toState}: {t.reason}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
