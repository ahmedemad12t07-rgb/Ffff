import React, { useState } from 'react';
import { Activity, AlertTriangle, ArrowRight, CheckCircle2, Clock, Database, FlaskConical, Globe, RefreshCw, ShieldAlert } from 'lucide-react';
import { apiRequest } from '../../../src/lib/api';
import type { Emp009OverviewData, Emp009PageKey } from '../components/Emp009Types';

interface Props {
  pageKey: Emp009PageKey;
  data: Emp009OverviewData;
  onRefresh: () => Promise<void>;
  onNavigate: (page: Emp009PageKey) => void;
  setNotice: (msg: string) => void;
}

export const MacroAnalyticsPages: React.FC<Props> = ({
  pageKey,
  data,
  onRefresh,
  onNavigate,
  setNotice,
}) => {
  const [busy, setBusy] = useState(false);

  // Surprise Form State (P18)
  const [srpEventId, setSrpEventId] = useState(String(data.economicEvents[0]?.event_id || 'EVT009-DEMO-NFP-202603'));
  const [srpIndId, setSrpIndId] = useState('NFP_CHANGE');
  const [srpActual, setSrpActual] = useState('128');
  const [conVal, setConVal] = useState('160');
  const [conCaptured, setConCaptured] = useState('2026-04-01T10:00:00Z');
  const [conRelease, setConRelease] = useState('2026-04-01T12:30:00Z');

  // Regime Custom Weights (P19)
  const [wRealYield, setWRealYield] = useState('0.20');
  const [wInflation, setWInflation] = useState('0.16');

  // Transmission Study Form (P21)
  const [trnDriver, setTrnDriver] = useState('TIPS_10Y_REAL');
  const [trnMethod, setTrnMethod] = useState('EVENT_STUDY');

  // Research Experiment Form (P22)
  const [expHyp, setExpHyp] = useState('10Y TIPS real yield downward momentum inversely transmits to XAUUSD returns');
  const [expTrials, setExpTrials] = useState('5');

  // PIT Reconstruction State (P23)
  const [pitAsOf, setPitAsOf] = useState('2026-02-20T00:00:00Z');
  const [pitResult, setPitResult] = useState<{
    asOfIso: string;
    futureHiddenCount: number;
    records: Array<{ dataId: string; indicatorId: string; originalReleaseValue: number; effectiveValueAtAsOf: number; activeVintageAtAsOf: string; isDemo: boolean }>;
  } | null>(null);
  const [revDataId, setRevDataId] = useState('OBS-DEMO-NFP-01');
  const [revVal, setRevVal] = useState('155');
  const [revReason, setRevReason] = useState('Benchmark seasonal adjustment check');

  const execAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      await onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Operation error');
    } finally {
      setBusy(false);
    }
  };

  // P01: Executive Macro Overview
  if (pageKey === 'P01_OVERVIEW') {
    const e16 = data.engines.find((e) => e.engineId === 'ENGINE-016');
    const e17 = data.engines.find((e) => e.engineId === 'ENGINE-017');
    const liveConnected = data.adapters.filter((a) => a.connectionStatus === 'CONNECTED').length;
    const repairPass = data.testRegistry.filter((t) => t.suite_group === 'REPAIR_CORE' && t.status === 'PASS').length;
    const gatesPass = data.acceptanceGates.filter((g) => g.status === 'PASS').length;

    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-3.5">
            <div className="text-[11px] font-mono text-[#9298A5]">OFFICIAL ENGINE COUNT</div>
            <div className="mt-1 text-xl font-bold font-mono text-[#F4D675] tabular-nums">{data.exactEngineCount} / 20</div>
            <div className="mt-1 text-[11px] text-[#9298A5]">Strictly ENGINE-001..020</div>
          </div>
          <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-3.5">
            <div className="text-[11px] font-mono text-[#9298A5]">QUANT MACRO REGIME</div>
            <div className="mt-1 text-sm font-bold font-mono text-[#F5F5F5]">{String(e17?.metrics.macroRegimeLabel ?? 'N/A')}</div>
            <div className="mt-1 text-[11px] text-amber-300 font-mono">{String(e17?.metrics.regimeState ?? 'UNKNOWN')}</div>
          </div>
          <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-3.5">
            <div className="text-[11px] font-mono text-[#9298A5]">ADAPTERS & OFFLINE GUARD</div>
            <div className="mt-1 text-xl font-bold font-mono text-[#F5F5F5] tabular-nums">{liveConnected} / {data.adapters.length} LIVE</div>
            <div className="mt-1 text-[11px] text-[#9298A5]">OFFLINE_BUILD_MODE = {String(data.offlineBuildMode)}</div>
          </div>
          <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-3.5">
            <div className="text-[11px] font-mono text-[#9298A5]">REPAIR TESTS & GATES</div>
            <div className="mt-1 text-xl font-bold font-mono text-emerald-400 tabular-nums">{repairPass}/5 · {gatesPass}/17</div>
            <div className="mt-1 text-[11px] text-[#9298A5]">Gate 16 & 17 Pending Independent Audit</div>
          </div>
        </div>

        {/* All 20 Engines Status Matrix */}
        <div className="border border-[#292E38] bg-[#11141B] rounded-lg overflow-hidden">
          <div className="flex items-center justify-between border-b border-[#292E38] px-4 py-3">
            <span className="text-xs font-bold text-[#F5F5F5]">20-Engine Macroeconomic Intelligence Matrix (XAUUSD)</span>
            <span className="text-[11px] font-mono text-[#9298A5]">Surprise: {String(e16?.metrics.latestClassification ?? 'N/A')}</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:gap-px bg-[#292E38]">
            {data.engines.map((eng) => {
              const targetPage =
                eng.engineId === 'ENGINE-016'
                  ? 'P18_SURPRISE'
                  : eng.engineId === 'ENGINE-017'
                  ? 'P19_REGIME'
                  : eng.engineId === 'ENGINE-018'
                  ? 'P20_SCENARIOS'
                  : eng.engineId === 'ENGINE-019'
                  ? 'P21_TRANSMISSION'
                  : eng.engineId === 'ENGINE-020'
                  ? 'P26_AUDIT'
                  : (`P${String(Number(eng.engineId.slice(-2)) + 2).padStart(2, '0')}_${eng.engineId.replace('-', '_')}` as Emp009PageKey);
              return (
                <button
                  key={eng.engineId}
                  type="button"
                  onClick={() => onNavigate(targetPage)}
                  className="flex items-center justify-between gap-3 bg-[#11141B] p-3 text-left hover:bg-[#151922] transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[11px] font-mono text-[#D4AF37]">
                      <span>{eng.engineId}</span>
                      <span className="text-[#9298A5]">· {eng.dataStatus}</span>
                    </div>
                    <div className="text-xs font-semibold text-[#F5F5F5] truncate">{eng.engineName}</div>
                    <div className="text-[11px] text-[#9298A5] truncate">{eng.summary}</div>
                  </div>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#9298A5]" />
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // P02: 10 Source Adapters
  if (pageKey === 'P02_SOURCES') {
    return (
      <div className="space-y-4">
        <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#F5F5F5]">{data.adapters.length} Modular Institutional Source Adapters</h2>
            <p className="text-xs text-[#9298A5]">
              OFFLINE_BUILD_MODE = <span className="font-mono text-amber-300">{String(data.offlineBuildMode)}</span> —{' '}
              {data.offlineBuildMode
                ? 'probes log OFFLINE_BLOCKED safely without external traffic.'
                : 'live probing active for public feeds and configured environment keys.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                execAction(async () => {
                  const res = await apiRequest<{ syncedSources: string[]; ingestedObservations: Array<unknown>; errors: Array<unknown> }>(
                    '/api/emp009/sources/sync-public',
                    { method: 'POST' }
                  );
                  setNotice(
                    `Public sync complete: ${res.syncedSources.length} live (${res.syncedSources.join(', ') || 'none'}), ${res.ingestedObservations.length} observations saved.`
                  );
                })
              }
              className="inline-flex items-center gap-1.5 rounded bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Sync 8 Public Sources</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('P28_MONITORING_ADMIN')}
              className="rounded border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs font-semibold text-[#F4D675] hover:border-[#D4AF37]"
            >
              Configure Admin Credentials
            </button>
          </div>
        </div>

        <div className="border border-[#292E38] bg-[#11141B] rounded-lg overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#292E38] bg-[#08090D] font-mono text-[10px] text-[#9298A5]">
              <tr>
                <th className="px-3 py-2.5">Source ID</th>
                <th className="px-3 py-2.5">Provider</th>
                <th className="px-3 py-2.5">Auth / Key</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">Last Outcome</th>
                <th className="px-3 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292E38]">
              {data.adapters.map((a) => (
                <tr key={a.sourceId} className="hover:bg-[#151922]">
                  <td className="px-3 py-2.5 font-mono text-[#D4AF37]">
                    {a.sourceId}
                    {a.isOptional ? (
                      <span className="ml-1.5 text-[9px] font-sans uppercase tracking-wide text-[#9298A5]">(OPTIONAL)</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="font-semibold text-[#F5F5F5]">{a.providerName}</div>
                    <div className="text-[10px] font-mono text-[#9298A5] truncate max-w-xs">{a.endpointTemplate}</div>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px] text-[#9298A5]">
                    {a.envKeyName || a.authMode} ({a.credentialsConfigured ? 'CONFIGURED' : 'NONE'})
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px]">
                    <span className={a.connectionStatus === 'CONNECTED' ? 'text-emerald-400' : 'text-amber-300'}>
                      {a.connectionStatus}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px] text-[#9298A5]">{a.lastOutcome || 'NOT_PROBED'}</td>
                  <td className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        execAction(async () => {
                          const res = await apiRequest<{ message: string }>(`/api/emp009/sources/${a.sourceId}/probe`, { method: 'POST' });
                          setNotice(`${a.sourceId}: ${res.message}`);
                        })
                      }
                      className="inline-flex items-center gap-1 rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1 text-[11px] font-semibold text-[#F5F5F5] hover:border-[#D4AF37]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>Probe</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // P18: Economic Surprise Intelligence (ENGINE-016)
  if (pageKey === 'P18_SURPRISE') {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Compute Surprise */}
          <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-3">
            <h3 className="text-xs font-bold text-[#F5F5F5]">ENGINE-016 · Economic Surprise Calculator (Actual − Consensus)</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <input value={srpEventId} onChange={(e) => setSrpEventId(e.target.value)} placeholder="Event ID" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]" />
              <input value={srpIndId} onChange={(e) => setSrpIndId(e.target.value)} placeholder="Indicator ID" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]" />
              <input value={srpActual} onChange={(e) => setSrpActual(e.target.value)} type="number" step="any" placeholder="Actual" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]" />
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                execAction(async () => {
                  const res = await apiRequest<{ classification: string; zScore: number }>('/api/emp009/surprise/compute', {
                    method: 'POST',
                    body: JSON.stringify({ eventId: srpEventId, indicatorId: srpIndId, actualValue: Number(srpActual) }),
                  });
                  setNotice(`Surprise Computed: Class=${res.classification}, Z=${res.zScore}`);
                })
              }
              className="rounded border border-[#D4AF37] bg-[#D4AF37]/15 px-3 py-1.5 text-xs font-semibold text-[#F4D675]"
            >
              Compute & Archive Surprise
            </button>
          </div>

          {/* Pre-release Consensus Capture (rejects post-event) */}
          <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-3">
            <h3 className="text-xs font-bold text-[#F5F5F5]">Pre-Release Consensus Governance (Rejects Post-Event Timestamp)</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <input value={conVal} onChange={(e) => setConVal(e.target.value)} type="number" step="any" placeholder="Consensus" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]" />
              <input value={conCaptured} onChange={(e) => setConCaptured(e.target.value)} placeholder="Captured ISO" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]" />
              <input value={conRelease} onChange={(e) => setConRelease(e.target.value)} placeholder="Release ISO" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]" />
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                execAction(async () => {
                  const res = await apiRequest<{ consensusId: string; consensusConfidence: string }>('/api/emp009/consensus', {
                    method: 'POST',
                    body: JSON.stringify({
                      eventId: srpEventId,
                      indicatorId: srpIndId,
                      consensusProvider: 'INSTITUTIONAL_SURVEY',
                      consensusValue: Number(conVal),
                      consensusStdDev: 12.0,
                      contributorCount: 18,
                      capturedAtIso: conCaptured,
                      releaseAtIso: conRelease,
                      isDemo: true,
                    }),
                  });
                  setNotice(`Pre-Release Consensus Captured: ${res.consensusId} (${res.consensusConfidence})`);
                })
              }
              className="rounded border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs font-semibold text-[#F5F5F5] hover:border-[#D4AF37]"
            >
              Record Consensus Snapshot
            </button>
          </div>
        </div>

        <div className="border border-[#292E38] bg-[#11141B] rounded-lg overflow-x-auto">
          <table className="w-full text-left text-xs font-mono">
            <thead className="border-b border-[#292E38] bg-[#08090D] text-[10px] text-[#9298A5]">
              <tr>
                <th className="px-3 py-2">Surprise ID</th>
                <th className="px-3 py-2">Indicator</th>
                <th className="px-3 py-2 text-right">Actual</th>
                <th className="px-3 py-2 text-right">Consensus</th>
                <th className="px-3 py-2 text-right">Z-Score</th>
                <th className="px-3 py-2">Gold Class</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292E38]">
              {data.surprises.map((s) => (
                <tr key={String(s.surprise_id)}>
                  <td className="px-3 py-2 text-[#D4AF37]">{String(s.surprise_id)}</td>
                  <td className="px-3 py-2 text-[#F5F5F5]">{String(s.indicator_id)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{String(s.actual_value)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{String(s.consensus_value ?? 'N/A')}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{String(s.z_score ?? 'N/A')}</td>
                  <td className="px-3 py-2 text-emerald-400">{String(s.classification)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // P19: Quantitative Macro Regime (ENGINE-017)
  if (pageKey === 'P19_REGIME') {
    return (
      <div className="space-y-4">
        <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-3">
          <h2 className="text-sm font-bold text-[#F5F5F5]">ENGINE-017 · 7-Factor Quantitative Macro Regime Classifier</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-[#9298A5]">Real Yield Weight</span>
              <input value={wRealYield} onChange={(e) => setWRealYield(e.target.value)} type="number" step="0.01" className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]" />
            </label>
            <label className="space-y-1">
              <span className="text-[#9298A5]">Inflation Weight</span>
              <input value={wInflation} onChange={(e) => setWInflation(e.target.value)} type="number" step="0.01" className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]" />
            </label>
            <div className="flex items-end">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  execAction(async () => {
                    const res = await apiRequest<{ regimeState: string; macroRegimeLabel: string; sensitivityDelta: number }>(
                      '/api/emp009/regime/compute',
                      {
                        method: 'POST',
                        body: JSON.stringify({
                          asOfIso: data.asOfIso,
                          weights: {
                            inflation: Number(wInflation),
                            growth: 0.15,
                            employment: 0.15,
                            realYield: Number(wRealYield),
                            policyExpectations: 0.14,
                            usd: 0.12,
                            financialConditions: 0.08,
                          },
                        }),
                      }
                    );
                    setNotice(`Regime Classified: ${res.regimeState} (${res.macroRegimeLabel}, Sensitivity Δ=${res.sensitivityDelta})`);
                  })
                }
                className="w-full rounded border border-[#D4AF37] bg-[#D4AF37]/15 px-3 py-1.5 text-xs font-semibold text-[#F4D675]"
              >
                Run Versioned Regime Classification
              </button>
            </div>
          </div>
        </div>

        <div className="border border-[#292E38] bg-[#11141B] rounded-lg overflow-x-auto">
          <table className="w-full text-left text-xs font-mono">
            <thead className="border-b border-[#292E38] bg-[#08090D] text-[10px] text-[#9298A5]">
              <tr>
                <th className="px-3 py-2">Regime ID</th>
                <th className="px-3 py-2">Model Version</th>
                <th className="px-3 py-2">State</th>
                <th className="px-3 py-2">Classification Label</th>
                <th className="px-3 py-2 text-right">Conf</th>
                <th className="px-3 py-2">Audit Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292E38]">
              {data.regimes.map((r) => (
                <tr key={String(r.regime_id)}>
                  <td className="px-3 py-2 text-[#D4AF37]">{String(r.regime_id)}</td>
                  <td className="px-3 py-2 text-[#9298A5]">{String(r.model_version)}</td>
                  <td className="px-3 py-2 text-[#F5F5F5]">{String(r.regime_state)}</td>
                  <td className="px-3 py-2 text-emerald-400">{String(r.macro_regime_label)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{(Number(r.confidence) * 100).toFixed(1)}%</td>
                  <td className="px-3 py-2 text-amber-300">{String(r.approval_status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // P20: All 11 Macro Scenarios (ENGINE-018)
  if (pageKey === 'P20_SCENARIOS') {
    return (
      <div className="space-y-4">
        <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-[#F5F5F5]">ENGINE-018 · All 11 Institutional Macro Scenarios</h2>
            <p className="text-xs text-[#9298A5]">Strict non-executable analytical scenarios containing all 9 mandatory governance fields.</p>
          </div>
          <span className="font-mono text-xs text-[#D4AF37]">{data.scenarios.length} / 11 COMPLETE</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {data.scenarios.map((s) => (
            <div key={s.scenarioId} className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-[#D4AF37]">{s.scenarioId}</span>
                <span className="font-mono text-[11px] text-[#F5F5F5] tabular-nums">Conf {(s.confidence * 100).toFixed(0)}% · {s.horizon}</span>
              </div>
              <div className="font-bold text-[#F5F5F5]">{s.title}</div>
              <div><span className="text-[#9298A5]">Trigger:</span> <span className="text-[#F5F5F5]">{s.trigger}</span></div>
              <div><span className="text-[#9298A5]">Supporting:</span> <span className="text-emerald-300">{s.supportingEvidence.join('; ')}</span></div>
              <div><span className="text-[#9298A5]">Contradictory:</span> <span className="text-amber-300">{s.contradictoryEvidence.join('; ')}</span></div>
              <div><span className="text-[#9298A5]">Confirmations:</span> <span className="text-[#F5F5F5]">{s.confirmations.join('; ')}</span></div>
              <div><span className="text-[#9298A5]">Invalidation:</span> <span className="text-red-300">{s.invalidatingConditions.join('; ')}</span></div>
              <div><span className="text-[#9298A5]">Uncertainty:</span> <span className="font-mono text-[#9298A5]">{s.uncertainty}</span></div>
              <div><span className="text-[#9298A5]">Transmission:</span> <span className="text-[#F5F5F5]">{s.transmissionExplanation}</span></div>
              <div className="pt-1 border-t border-[#292E38] text-[10px] font-mono text-[#9298A5]">{s.notATradeOrderDisclaimer}</div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // P21: Macro-to-Gold 11-Step Transmission & Attribution (ENGINE-019)
  if (pageKey === 'P21_TRANSMISSION') {
    const latestStudy = data.transmissionStudies[0];
    const chain = latestStudy ? (JSON.parse(String(latestStudy.causal_chain_json || '[]')) as Array<{ step: number; stage: string; observation: string }>) : [];
    const caveats = latestStudy ? (JSON.parse(String(latestStudy.caveats_json || '[]')) as string[]) : [];

    return (
      <div className="space-y-4">
        <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-3">
          <h2 className="text-sm font-bold text-[#F5F5F5]">ENGINE-019 · 11-Step Macro-to-Gold Transmission & Event Attribution</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
            <select value={trnDriver} onChange={(e) => setTrnDriver(e.target.value)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]">
              <option value="TIPS_10Y_REAL">TIPS_10Y_REAL</option>
              <option value="DXY_INDEX">DXY_INDEX</option>
              <option value="US10Y_NOMINAL">US10Y_NOMINAL</option>
              <option value="FED_FUNDS_UPPER">FED_FUNDS_UPPER</option>
            </select>
            <select value={trnMethod} onChange={(e) => setTrnMethod(e.target.value)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]">
              <option value="EVENT_STUDY">EVENT_STUDY</option>
              <option value="REGRESSION">REGRESSION</option>
              <option value="LAGGED_TRANSMISSION">LAGGED_TRANSMISSION</option>
              <option value="CORRELATION">CORRELATION</option>
              <option value="CONDITIONAL_ANALYSIS">CONDITIONAL_ANALYSIS</option>
              <option value="STRUCTURAL_BREAK">STRUCTURAL_BREAK</option>
              <option value="SENSITIVITY_ANALYSIS">SENSITIVITY_ANALYSIS</option>
            </select>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                execAction(async () => {
                  const res = await apiRequest<{ studyId: string; correlationPearson: number | null }>('/api/emp009/transmission/study', {
                    method: 'POST',
                    body: JSON.stringify({ driverIndicatorId: trnDriver, method: trnMethod, windowMinutes: 240, asOfIso: data.asOfIso }),
                  });
                  setNotice(`Transmission Study Saved: ${res.studyId} (r=${res.correlationPearson ?? 'N/A'})`);
                })
              }
              className="rounded border border-[#D4AF37] bg-[#D4AF37]/15 px-3 py-1.5 text-xs font-semibold text-[#F4D675]"
            >
              Execute Attribution Study
            </button>
          </div>
        </div>

        {latestStudy && (
          <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-mono text-[#D4AF37]">{String(latestStudy.study_id)} · {String(latestStudy.method)}</span>
              <span className="font-mono text-[#9298A5] tabular-nums">
                r={String(latestStudy.correlation_pearson ?? 'N/A')} · R2={String(latestStudy.r_squared ?? 'N/A')} · n={String(latestStudy.sample_size)}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {chain.map((c) => (
                <div key={c.step} className="border border-[#292E38] bg-[#08090D] rounded p-2.5 text-xs">
                  <div className="font-mono text-[10px] text-[#D4AF37]">STEP {c.step} · {c.stage}</div>
                  <div className="mt-1 text-[#F5F5F5]">{c.observation}</div>
                </div>
              ))}
            </div>
            <div className="text-[11px] font-mono text-amber-300">{caveats.join(' | ')}</div>
          </div>
        )}
      </div>
    );
  }

  // P22: Quantitative Research Lab (OOS + Holm-Bonferroni)
  if (pageKey === 'P22_RESEARCH') {
    return (
      <div className="space-y-4">
        <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-3">
          <h2 className="text-sm font-bold text-[#F5F5F5] inline-flex items-center gap-2">
            <FlaskConical className="h-4 w-4 text-[#D4AF37]" />
            Quantitative Research Lab (Walk-Forward OOS + Holm-Bonferroni Correction)
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs">
            <input value={expHyp} onChange={(e) => setExpHyp(e.target.value)} className="sm:col-span-2 rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
            <input value={expTrials} onChange={(e) => setExpTrials(e.target.value)} type="number" min="1" max="100" placeholder="Trials N" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]" />
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                execAction(async () => {
                  const res = await apiRequest<{ experimentId: string; outcome: string; overfittingRisk: string }>('/api/emp009/research/experiment', {
                    method: 'POST',
                    body: JSON.stringify({
                      hypothesis: expHyp,
                      indicatorIds: ['TIPS_10Y_REAL', 'DXY_INDEX', 'XAUUSD_SPOT'],
                      oosSplitRatio: 0.3,
                      nTrialsTested: Number(expTrials),
                    }),
                  });
                  setNotice(`Experiment ${res.experimentId}: Outcome=${res.outcome} (Overfitting=${res.overfittingRisk})`);
                })
              }
              className="rounded border border-[#D4AF37] bg-[#D4AF37]/15 px-3 py-1.5 font-semibold text-[#F4D675]"
            >
              Run & Archive Experiment
            </button>
          </div>
        </div>

        <div className="border border-[#292E38] bg-[#11141B] rounded-lg overflow-x-auto">
          <table className="w-full text-left text-xs font-mono">
            <thead className="border-b border-[#292E38] bg-[#08090D] text-[10px] text-[#9298A5]">
              <tr>
                <th className="px-3 py-2">Experiment ID</th>
                <th className="px-3 py-2">Hypothesis</th>
                <th className="px-3 py-2 text-right">IS R2 / OOS R2</th>
                <th className="px-3 py-2 text-right">p / Holm</th>
                <th className="px-3 py-2">Overfit</th>
                <th className="px-3 py-2">Outcome</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292E38]">
              {data.researchExperiments.map((e) => (
                <tr key={String(e.experiment_id)}>
                  <td className="px-3 py-2 text-[#D4AF37]">{String(e.experiment_id)}</td>
                  <td className="px-3 py-2 font-sans text-[#F5F5F5] max-w-xs truncate">{String(e.hypothesis)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{String(e.in_sample_r2)} / {String(e.out_of_sample_r2)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{String(e.raw_p_value)} / {String(e.holm_bonferroni_threshold)}</td>
                  <td className="px-3 py-2 text-amber-300">{String(e.overfitting_risk)}</td>
                  <td className="px-3 py-2 text-[#F5F5F5]">{String(e.outcome)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // P23: Point-in-Time Reconstruction & Immutable Vintages
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-3">
          <h3 className="text-xs font-bold text-[#F5F5F5] inline-flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5 text-[#D4AF37]" />
            Point-in-Time World Reconstructor (Anti-Lookahead Guard)
          </h3>
          <div className="flex gap-2">
            <input value={pitAsOf} onChange={(e) => setPitAsOf(e.target.value)} className="flex-1 rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs font-mono text-[#F5F5F5]" />
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                execAction(async () => {
                  const res = await apiRequest<typeof pitResult>('/api/emp009/pit/reconstruct', {
                    method: 'POST',
                    body: JSON.stringify({ asOfIso: pitAsOf, includeDemo: true }),
                  });
                  setPitResult(res);
                  setNotice(`PIT World at ${pitAsOf}: ${res?.records.length ?? 0} visible, ${res?.futureHiddenCount ?? 0} future hidden.`);
                })
              }
              className="rounded border border-[#D4AF37] bg-[#D4AF37]/15 px-3 py-1.5 text-xs font-semibold text-[#F4D675]"
            >
              Reconstruct As-Of
            </button>
          </div>
          {pitResult && (
            <div className="text-xs font-mono text-emerald-400">
              Visible at {pitResult.asOfIso}: {pitResult.records.length} | Future Records Hidden: {pitResult.futureHiddenCount}
            </div>
          )}
        </div>

        <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-3">
          <h3 className="text-xs font-bold text-[#F5F5F5] inline-flex items-center gap-1.5">
            <Database className="h-3.5 w-3.5 text-[#D4AF37]" />
            Append Revision Vintage (First-Print Preserved)
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
            <input value={revDataId} onChange={(e) => setRevDataId(e.target.value)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]" />
            <input value={revVal} onChange={(e) => setRevVal(e.target.value)} type="number" step="any" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]" />
            <input value={revReason} onChange={(e) => setRevReason(e.target.value)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              execAction(async () => {
                const res = await apiRequest<{ vintageId: string; revisionNumber: number }>('/api/emp009/pit/revise', {
                  method: 'POST',
                  body: JSON.stringify({
                    dataId: revDataId,
                    revisedValue: Number(revVal),
                    revisionTimestamp: new Date().toISOString(),
                    vintageDate: new Date().toISOString().slice(0, 10),
                    reason: revReason,
                    sourceVersion: 'MANUAL-REV-v1',
                  }),
                });
                setNotice(`Revision Appended: ${res.vintageId} (Rev #${res.revisionNumber})`);
              })
            }
            className="rounded border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs font-semibold text-[#F5F5F5] hover:border-[#D4AF37]"
          >
            Append Immutable Vintage
          </button>
        </div>
      </div>

      <div className="border border-[#292E38] bg-[#11141B] rounded-lg overflow-x-auto">
        <table className="w-full text-left text-xs font-mono">
          <thead className="border-b border-[#292E38] bg-[#08090D] text-[10px] text-[#9298A5]">
            <tr>
              <th className="px-3 py-2">Vintage ID</th>
              <th className="px-3 py-2">Indicator</th>
              <th className="px-3 py-2">Rev #</th>
              <th className="px-3 py-2 text-right">Value</th>
              <th className="px-3 py-2">Vintage Date</th>
              <th className="px-3 py-2">Reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#292E38]">
            {data.vintages.slice(0, 25).map((v) => (
              <tr key={String(v.vintage_id)}>
                <td className="px-3 py-2 text-[#D4AF37]">{String(v.vintage_id)}</td>
                <td className="px-3 py-2 text-[#F5F5F5]">{String(v.indicator_id)}</td>
                <td className="px-3 py-2 text-[#9298A5]">v{String(v.revision_number)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{String(v.value)}</td>
                <td className="px-3 py-2 text-[#9298A5]">{String(v.vintage_date)}</td>
                <td className="px-3 py-2 font-sans text-[#9298A5] truncate max-w-xs">{String(v.reason)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
