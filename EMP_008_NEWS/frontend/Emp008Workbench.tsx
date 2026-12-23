import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  Calendar,
  ClipboardCheck,
  Clock,
  Download,
  FileText,
  GitCompare,
  Globe,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest, getSessionToken } from '../../src/lib/api';

type Emp008Screen =
  | 'OVERVIEW'
  | 'SOURCES'
  | 'CALENDAR'
  | 'PIT_EXPLORER'
  | 'NEWS_LAB'
  | 'SURPRISE_REVISIONS'
  | 'EVENT_STUDIES'
  | 'ALERTS_CONTRACTS_REPORTS'
  | 'SECURITY_TESTS';

const SCREENS: Array<{ id: Emp008Screen; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'OVERVIEW', label: 'Executive Overview', icon: BarChart3 },
  { id: 'SOURCES', label: '13 Source Adapters', icon: Globe },
  { id: 'CALENDAR', label: 'Economic Calendar', icon: Calendar },
  { id: 'PIT_EXPLORER', label: 'Point-in-Time (asOf)', icon: Clock },
  { id: 'NEWS_LAB', label: 'News Verification & Conflicts', icon: ShieldCheck },
  { id: 'SURPRISE_REVISIONS', label: 'Surprise & Revisions', icon: GitCompare },
  { id: 'EVENT_STUDIES', label: 'XAUUSD Event Studies', icon: Activity },
  { id: 'ALERTS_CONTRACTS_REPORTS', label: 'Alerts, 15 Contracts & Reports', icon: FileText },
  { id: 'SECURITY_TESTS', label: 'Security, Audit & 38 Tests', icon: Lock },
];

interface OverviewData {
  identity: {
    employeeId: string;
    name: string;
    role: string;
    manager: string;
    market: string;
    primaryTimeframe: string;
    supportingTimeframes: string[];
    modelVersion: string;
    offlineBuildMode: boolean;
    authorityMode: string;
  };
  engines: Array<Record<string, any>>;
  repositoryCounts: Record<string, number>;
  sources: Array<Record<string, any>>;
  calendar: Array<Record<string, any>>;
  indicators: Array<Record<string, any>>;
  newsItems: Array<Record<string, any>>;
  firstPrints: Array<Record<string, any>>;
  revisions: Array<Record<string, any>>;
  consensusSnapshots: Array<Record<string, any>>;
  surprises: Array<Record<string, any>>;
  conflicts: Array<Record<string, any>>;
  corrections: Array<Record<string, any>>;
  studies: Array<Record<string, any>>;
  alerts: Array<Record<string, any>>;
  sourceFailures: Array<Record<string, any>>;
  modelVersions: Array<Record<string, any>>;
  contracts: Array<Record<string, any>>;
  reports: Array<Record<string, any>>;
  backups: Array<Record<string, any>>;
  tests: Array<Record<string, any>>;
  settings: Array<Record<string, any>>;
  auditLogs: Array<Record<string, any>>;
  auditChain: { valid: boolean; totalEntries: number; brokenAtAuditId: string | null };
}

export function Emp008Workbench() {
  const [screen, setScreen] = useState<Emp008Screen>('OVERVIEW');
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Interactive Form States
  const [pitAsOf, setPitAsOf] = useState('2026-02-20T00:00:00Z');
  const [pitResult, setPitResult] = useState<Record<string, any> | null>(null);

  const [calName, setCalName] = useState('US Core PPI MoM');
  const [calIndicator, setCalIndicator] = useState('US_PPI_MOM');
  const [calPeriod, setCalPeriod] = useState('2026-12');
  const [calSched, setCalSched] = useState('2026-12-16T13:30:00Z');
  const [calCons, setCalCons] = useState('0.2');

  const [newsHeadline, setNewsHeadline] = useState('BLS confirms CPI +0.4% MoM led by shelter services');
  const [newsPublisher, setNewsPublisher] = useState('Financial News Wire');
  const [newsOrigPublisher, setNewsOrigPublisher] = useState('U.S. Bureau of Labor Statistics');
  const [newsOrigSource, setNewsOrigSource] = useState('BLS');
  const [newsContext, setNewsContext] = useState('Official BLS release table verifies headline CPI rose 0.4% seasonally adjusted in January.');
  const [newsConfirmations, setNewsConfirmations] = useState('BLS, FRED');
  const [newsHeadlineOnly, setNewsHeadlineOnly] = useState(false);

  const [studyEventId, setStudyEventId] = useState('EVT8-NFP-202602');
  const [selectedStudy, setSelectedStudy] = useState<Record<string, any> | null>(null);

  const [prohibitedCheck, setProhibitedCheck] = useState<string | null>(null);
  const [testRunResult, setTestRunResult] = useState<Record<string, any> | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      setError(null);
      const res = await apiRequest<OverviewData>('/api/emp008/overview');
      setData(res);
      if (res.studies.length > 0 && !selectedStudy) {
        try {
          setSelectedStudy(JSON.parse(String(res.studies[0].payload_json)));
        } catch {
          // ignore
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load EMP-008 intelligence workbench');
    } finally {
      setLoading(false);
    }
  }, [selectedStudy]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const runAction = async (label: string, fn: () => Promise<void>) => {
    setError(null);
    setNotice(label);
    try {
      await fn();
      await loadOverview();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action failed');
    } finally {
      setNotice(null);
    }
  };

  const downloadAuthFile = async (url: string, fileName: string) => {
    const token = getSessionToken();
    const resp = await fetch(url, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
    const blob = await resp.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(objUrl);
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-8 text-center text-sm text-[#9298A5]">
        Loading EMP-008 TITAN NEWS INTELLIGENCE SUPREME...
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-xl border border-[#E34D59]/40 bg-[#11141B] p-6 text-sm text-[#E34D59]">
        {error || 'Unable to initialize EMP-008.'}
      </div>
    );
  }

  const passedTests = data.tests.filter((t) => t.status === 'PASS').length;
  const connectedSources = data.sources.filter((s) => s.connection_status === 'CONNECTED').length;

  return (
    <div className="space-y-5 font-en" dir="ltr">
      {/* Institutional Header */}
      <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="text-[11px] font-semibold tracking-widest text-[#D4AF37]">
              SUPREME GOLD AI INSTITUTION · MGR-001 DIVISION
            </div>
            <h1 className="mt-1 text-xl font-bold text-[#F5F5F5]">
              EMP-008 — TITAN NEWS INTELLIGENCE SUPREME
            </h1>
            <p className="mt-1 text-xs text-[#9298A5]">
              Economic News Intelligence Analyst · Exclusive Instrument: XAUUSD (M15 / H1 / H4) · Authority: Informational & Evidentiary Only (Zero Trading Authority)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-md border border-[#292E38] bg-[#151922] px-3 py-1.5 font-mono text-[#F4D675]">
              {data.identity.modelVersion}
            </span>
            <span className="rounded-md border border-[#292E38] bg-[#151922] px-3 py-1.5 text-[#9298A5]">
              OFFLINE_BUILD_MODE: {data.identity.offlineBuildMode ? 'TRUE (Local Only)' : 'FALSE (Live Enabled)'}
            </span>
            <button
              type="button"
              onClick={() => void loadOverview()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#292E38] bg-[#151922] px-3 py-1.5 text-[#F5F5F5] hover:border-[#D4AF37]"
            >
              <RefreshCw className="h-3.5 w-3.5 text-[#D4AF37]" />
              Refresh
            </button>
          </div>
        </div>

        {/* Sub-Navigation */}
        <div className="mt-4 flex flex-wrap gap-1.5 border-t border-[#292E38] pt-3">
          {SCREENS.map((s) => {
            const Icon = s.icon;
            const active = screen === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setScreen(s.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[#D4AF37] text-[#08090D]'
                    : 'border border-[#292E38] bg-[#151922] text-[#9298A5] hover:text-[#F5F5F5]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {s.label}
              </button>
            );
          })}
        </div>
      </div>

      {notice && (
        <div className="rounded-lg border border-[#D4AF37]/40 bg-[#151922] px-4 py-2.5 text-xs text-[#F4D675]">
          Executing: {notice}...
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-[#E34D59]/40 bg-[#151922] px-4 py-2.5 text-xs text-[#E34D59]">
          {error}
        </div>
      )}

      {/* SCREEN 1: EXECUTIVE OVERVIEW */}
      {screen === 'OVERVIEW' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
              <div className="text-[11px] text-[#9298A5]">Engines / Layers</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[#F5F5F5]">
                {data.engines.length} / 8
              </div>
              <div className="mt-1 text-[11px] text-[#9298A5]">26 deterministic analytical engines</div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
              <div className="text-[11px] text-[#9298A5]">Registered Sources</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[#F5F5F5]">
                {data.sources.length} ({connectedSources} Live)
              </div>
              <div className="mt-1 text-[11px] text-[#9298A5]">Honest connectivity · OFFLINE safe</div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
              <div className="text-[11px] text-[#9298A5]">Validation Evidence</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[#F4D675]">
                {passedTests} / {data.tests.length}
              </div>
              <div className="mt-1 text-[11px] text-[#9298A5]">30 domain + 8 security checks</div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
              <div className="text-[11px] text-[#9298A5]">Audit Chain Integrity</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[#22C55E]">
                {data.auditChain.valid ? 'VALID' : 'BROKEN'}
              </div>
              <div className="mt-1 text-[11px] text-[#9298A5]">
                {data.auditChain.totalEntries} immutable SHA-256 entries
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
              <h2 className="text-sm font-semibold text-[#F5F5F5]">20 Persistent Repositories Status</h2>
              <div className="mt-3 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {Object.entries(data.repositoryCounts).map(([name, cnt]) => (
                  <div
                    key={name}
                    className="flex items-center justify-between rounded-md border border-[#292E38] bg-[#151922] px-2.5 py-1.5 text-xs"
                  >
                    <span className="truncate font-mono text-[11px] text-[#9298A5]">{name.replace('emp008_', '')}</span>
                    <span className="font-mono font-semibold tabular-nums text-[#F5F5F5]">{cnt}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
              <h2 className="text-sm font-semibold text-[#F5F5F5]">26 Internal Engines Across L01–L08</h2>
              <div className="mt-3 max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {data.engines.map((eng) => (
                  <div
                    key={eng.engineId}
                    className="flex items-center justify-between rounded-md border border-[#292E38] bg-[#151922] px-3 py-2 text-xs"
                  >
                    <div>
                      <div className="font-medium text-[#F5F5F5]">{eng.engineName}</div>
                      <div className="text-[11px] text-[#9298A5]">{eng.layer} · Tests: {(eng.testCoverage || []).join(', ') || 'Core'}</div>
                    </div>
                    <span className="font-mono text-[11px] text-[#D4AF37]">{eng.version}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SCREEN 2: 13 SOURCE ADAPTERS */}
      {screen === 'SOURCES' && (
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#F5F5F5]">13 Independent Official Source Adapters</h2>
              <p className="text-xs text-[#9298A5]">
                No source is marked CONNECTED without an executed HTTP response and validated payload schema.
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#292E38] text-[#9298A5]">
                  <th className="py-2 pr-3">Provider</th>
                  <th className="py-2 pr-3">Category · Auth</th>
                  <th className="py-2 pr-3">License · TZ</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Evidence / Last Check</th>
                  <th className="py-2 text-right">Probe</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#292E38]/60">
                {data.sources.map((s) => (
                  <tr key={s.provider_id} className="hover:bg-[#151922]/60">
                    <td className="py-2.5 pr-3">
                      <div className="font-semibold text-[#F5F5F5]">{s.provider_id}</div>
                      <div className="text-[11px] text-[#9298A5]">{s.provider_name}</div>
                    </td>
                    <td className="py-2.5 pr-3 text-[#9298A5]">
                      {s.data_category} · {s.auth_method}
                    </td>
                    <td className="py-2.5 pr-3 text-[#9298A5]">
                      {s.license_status} · {s.publication_timezone}
                    </td>
                    <td className="py-2.5 pr-3 font-mono font-semibold text-[#F4D675]">
                      {s.connection_status}
                    </td>
                    <td className="py-2.5 pr-3 text-[11px] text-[#9298A5]">
                      {s.evidence_reference || s.subscription_requirement}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(`Probing ${s.provider_id}`, async () => {
                            await apiRequest(`/api/emp008/sources/${s.provider_id}/probe`, { method: 'POST' });
                          })
                        }
                        className="rounded border border-[#292E38] bg-[#151922] px-2.5 py-1 text-[11px] text-[#F5F5F5] hover:border-[#D4AF37]"
                      >
                        Probe
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SCREEN 3: ECONOMIC CALENDAR */}
      {screen === 'CALENDAR' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="text-sm font-semibold text-[#F5F5F5]">Schedule / Ingest Canonical Event</h2>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-5">
              <input
                value={calName}
                onChange={(e) => setCalName(e.target.value)}
                placeholder="Event Name"
                className="rounded-md border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5]"
              />
              <select
                value={calIndicator}
                onChange={(e) => setCalIndicator(e.target.value)}
                className="rounded-md border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5]"
              >
                {data.indicators.map((ind) => (
                  <option key={ind.indicator_id} value={ind.indicator_id}>
                    {ind.indicator_id}
                  </option>
                ))}
              </select>
              <input
                value={calPeriod}
                onChange={(e) => setCalPeriod(e.target.value)}
                placeholder="Reference Period"
                className="rounded-md border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5]"
              />
              <input
                value={calSched}
                onChange={(e) => setCalSched(e.target.value)}
                placeholder="Scheduled UTC ISO"
                className="rounded-md border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5]"
              />
              <div className="flex gap-2">
                <input
                  value={calCons}
                  onChange={(e) => setCalCons(e.target.value)}
                  placeholder="Consensus"
                  className="w-24 rounded-md border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5]"
                />
                <button
                  type="button"
                  onClick={() =>
                    void runAction('Ingesting canonical event', async () => {
                      await apiRequest('/api/emp008/events/action', {
                        method: 'POST',
                        body: JSON.stringify({
                          action: 'INGEST',
                          eventName: calName,
                          indicatorId: calIndicator,
                          referencePeriod: calPeriod,
                          scheduledAt: calSched,
                          consensus: calCons ? Number(calCons) : null,
                          importance: 'HIGH',
                        }),
                      });
                    })
                  }
                  className="flex-1 rounded-md bg-[#D4AF37] px-3 py-1.5 text-xs font-semibold text-[#08090D]"
                >
                  Schedule
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="text-sm font-semibold text-[#F5F5F5]">Institutional Economic Calendar (DEMONSTRATION DATA & Verified Releases)</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#292E38] text-[#9298A5]">
                    <th className="py-2 pr-3">Event · Canonical ID</th>
                    <th className="py-2 pr-3">Scheduled (UTC · Orig TZ)</th>
                    <th className="py-2 pr-3">A / C / P (Rev)</th>
                    <th className="py-2 pr-3">Status · Class</th>
                    <th className="py-2 text-right">Lifecycle Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]/60">
                  {data.calendar.map((e) => (
                    <tr key={e.event_id}>
                      <td className="py-2.5 pr-3">
                        <div className="font-semibold text-[#F5F5F5]">{e.event_name}</div>
                        <div className="font-mono text-[11px] text-[#9298A5]">{e.canonical_event_id}</div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-[11px] text-[#9298A5]">
                        <div>{e.scheduled_at}</div>
                        <div>{e.local_time} ({e.original_timezone})</div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums text-[#F5F5F5]">
                        {e.actual ?? 'NULL'} / {e.consensus ?? 'NULL'} / {e.previous ?? 'NULL'}
                        {e.revised_previous !== null && e.revised_previous !== e.previous ? ` (Rev ${e.revised_previous})` : ''}
                      </td>
                      <td className="py-2.5 pr-3 text-[11px]">
                        <div className="font-mono font-semibold text-[#F4D675]">{e.release_status}</div>
                        <div className="text-[#9298A5]">{e.importance} · {e.data_class}</div>
                      </td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(`Computing surprise for ${e.event_id}`, async () => {
                                await apiRequest('/api/emp008/surprise/compute', {
                                  method: 'POST',
                                  body: JSON.stringify({ eventId: e.event_id }),
                                });
                              })
                            }
                            className="rounded border border-[#292E38] bg-[#151922] px-2 py-1 text-[11px] text-[#F5F5F5]"
                          >
                            Surprise
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(`Adding prior revision on ${e.event_id}`, async () => {
                                await apiRequest('/api/emp008/events/action', {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    action: 'ADD_REVISION',
                                    eventId: e.event_id,
                                    revisedPrevious: Number(e.previous ?? 0) + 0.1,
                                  }),
                                });
                              })
                            }
                            className="rounded border border-[#292E38] bg-[#151922] px-2 py-1 text-[11px] text-[#9298A5]"
                          >
                            Revise Prev
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SCREEN 4: POINT-IN-TIME EXPLORER */}
      {screen === 'PIT_EXPLORER' && (
        <div className="space-y-4 rounded-xl border border-[#292E38] bg-[#11141B] p-4">
          <div>
            <h2 className="text-sm font-semibold text-[#F5F5F5]">Bitemporal Point-in-Time Reconstruction (`asOf(ts)`)</h2>
            <p className="text-xs text-[#9298A5]">
              Reconstructs exact market information available at or before `asOf`, excluding post-cutoff revisions and look-ahead releases.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              value={pitAsOf}
              onChange={(e) => setPitAsOf(e.target.value)}
              className="w-72 rounded-md border border-[#292E38] bg-[#08090D] px-3 py-1.5 font-mono text-xs text-[#F5F5F5]"
            />
            <button
              type="button"
              onClick={() =>
                void runAction(`Querying asOf(${pitAsOf})`, async () => {
                  const res = await apiRequest<Record<string, any>>('/api/emp008/pit/query', {
                    method: 'POST',
                    body: JSON.stringify({ asOfIso: pitAsOf }),
                  });
                  setPitResult(res.output);
                })
              }
              className="rounded-md bg-[#D4AF37] px-4 py-1.5 text-xs font-semibold text-[#08090D]"
            >
              Reconstruct World State
            </button>
            <button
              type="button"
              onClick={() => setPitAsOf('2026-02-20T00:00:00Z')}
              className="rounded-md border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs text-[#9298A5]"
            >
              Pre-NFP Revision (2026-02-20)
            </button>
            <button
              type="button"
              onClick={() => setPitAsOf('2026-04-01T00:00:00Z')}
              className="rounded-md border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs text-[#9298A5]"
            >
              Post-Revision (2026-04-01)
            </button>
          </div>

          {pitResult && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div className="rounded-lg border border-[#292E38] bg-[#151922] p-3 text-xs">
                <div className="text-[#9298A5]">Status</div>
                <div className="mt-1 font-mono font-bold text-[#F4D675]">{pitResult.pitStatus}</div>
              </div>
              <div className="rounded-lg border border-[#292E38] bg-[#151922] p-3 text-xs">
                <div className="text-[#9298A5]">Included Records (&le; asOf)</div>
                <div className="mt-1 font-mono font-bold text-[#22C55E]">{pitResult.includedCount}</div>
              </div>
              <div className="rounded-lg border border-[#292E38] bg-[#151922] p-3 text-xs">
                <div className="text-[#9298A5]">Excluded Future Records (&gt; asOf)</div>
                <div className="mt-1 font-mono font-bold text-[#E34D59]">{pitResult.excludedFutureCount}</div>
              </div>
              <div className="md:col-span-3 rounded-lg border border-[#292E38] bg-[#08090D] p-3 font-mono text-[11px] text-[#9298A5]">
                First-Prints Visible: {pitResult.reconstructedFirstPrints?.length || 0} · Revisions Visible: {pitResult.reconstructedRevisions?.length || 0} · Consensus Visible: {pitResult.reconstructedConsensus?.length || 0} · News Visible: {pitResult.reconstructedNews?.length || 0}
              </div>
            </div>
          )}
        </div>
      )}

      {/* SCREEN 5: NEWS VERIFICATION & CONFLICTS */}
      {screen === 'NEWS_LAB' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="text-sm font-semibold text-[#F5F5F5]">Verify & Ingest Institutional News Item</h2>
            <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
              <input
                value={newsHeadline}
                onChange={(e) => setNewsHeadline(e.target.value)}
                placeholder="Headline (sanitized untrusted text)"
                className="rounded-md border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5]"
              />
              <input
                value={newsConfirmations}
                onChange={(e) => setNewsConfirmations(e.target.value)}
                placeholder="Independent Confirmations (comma separated)"
                className="rounded-md border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5]"
              />
              <input
                value={newsPublisher}
                onChange={(e) => setNewsPublisher(e.target.value)}
                placeholder="Wire / Secondary Publisher"
                className="rounded-md border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5]"
              />
              <input
                value={newsOrigPublisher}
                onChange={(e) => setNewsOrigPublisher(e.target.value)}
                placeholder="Original Issuer Authority"
                className="rounded-md border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5]"
              />
              <textarea
                value={newsContext}
                onChange={(e) => setNewsContext(e.target.value)}
                rows={2}
                className="md:col-span-2 rounded-md border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5]"
              />
              <div className="flex items-center gap-3 md:col-span-2">
                <label className="inline-flex items-center gap-2 text-xs text-[#9298A5]">
                  <input
                    type="checkbox"
                    checked={newsHeadlineOnly}
                    onChange={(e) => setNewsHeadlineOnly(e.target.checked)}
                  />
                  Simulate Headline-Only Unconfirmed Wire
                </label>
                <button
                  type="button"
                  onClick={() =>
                    void runAction('Running 10-step news verification', async () => {
                      await apiRequest('/api/emp008/news/verify', {
                        method: 'POST',
                        body: JSON.stringify({
                          canonicalEventId: 'CAN-US-BLS-US_CPI_MOM-2026_01',
                          headline: newsHeadline,
                          publisher: newsPublisher,
                          originalPublisher: newsOrigPublisher,
                          originalUrl: 'https://www.bls.gov/cpi/',
                          originalSourceId: newsOrigSource,
                          publicationTimestamp: new Date(Date.now() - 60_000).toISOString(),
                          fullContextText: newsHeadlineOnly ? '' : newsContext,
                          headlineOnly: newsHeadlineOnly,
                          independentConfirmationSources: newsConfirmations
                            .split(',')
                            .map((x) => x.trim())
                            .filter(Boolean),
                        }),
                      });
                    })
                  }
                  className="ml-auto rounded-md bg-[#D4AF37] px-4 py-1.5 text-xs font-semibold text-[#08090D]"
                >
                  Verify & Store
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="text-sm font-semibold text-[#F5F5F5]">News Identity Archive & Conflicting Claims</h2>
            <div className="mt-3 space-y-2">
              {data.newsItems.map((n) => (
                <div key={n.news_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#F5F5F5]">{n.headline}</span>
                    <span className="font-mono text-[#F4D675]">
                      {n.verification_status} · {n.source_confidence} · {n.version_id}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-[#9298A5]">
                    Wire: {n.publisher} · Original Issuer: {n.original_publisher} ({n.original_source_id}) · Pub: {n.publication_timestamp}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* SCREEN 6: SURPRISE & REVISIONS */}
      {screen === 'SURPRISE_REVISIONS' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="text-sm font-semibold text-[#F5F5F5]">Immutable First-Print Archive (SQLite Trigger Locked)</h2>
            <div className="mt-3 space-y-2">
              {data.firstPrints.map((fp) => (
                <div key={fp.first_print_id} className="rounded-md border border-[#292E38] bg-[#151922] p-2.5 text-xs">
                  <div className="flex justify-between font-mono text-[#F4D675]">
                    <span>{fp.canonical_event_id}</span>
                    <span>v{fp.version_no}</span>
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-[#9298A5]">
                    Actual: {fp.actual_value} · Original Previous: {fp.previous_value} · Consensus: {fp.consensus_value ?? 'NULL'}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="text-sm font-semibold text-[#F5F5F5]">Separate Revised Data & Surprise Calculations</h2>
            <div className="mt-3 space-y-2">
              {data.revisions.map((r) => (
                <div key={r.revision_id} className="rounded-md border border-[#292E38] bg-[#151922] p-2.5 text-xs">
                  <div className="flex justify-between font-mono text-[#F5F5F5]">
                    <span>{r.canonical_event_id}</span>
                    <span className="text-[#D4AF37]">Δ {r.revision_amount >= 0 ? `+${r.revision_amount}` : r.revision_amount}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-[#9298A5]">
                    Original Prev: {r.original_previous} &rarr; Revised Prev: {r.revised_previous} (Available: {r.revision_available_at})
                  </div>
                </div>
              ))}
              {data.surprises.slice(0, 6).map((s) => (
                <div key={s.surprise_id} className="rounded-md border border-[#292E38] bg-[#08090D] p-2.5 text-xs">
                  <div className="flex justify-between font-mono text-[#F5F5F5]">
                    <span>{s.event_id} ({s.indicator_id})</span>
                    <span>S = {s.raw_surprise ?? 'NULL'} · Z = {s.standardized_z ?? s.z_status}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-[#9298A5]">{s.economic_meaning}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* SCREEN 7: XAUUSD EVENT STUDIES */}
      {screen === 'EVENT_STUDIES' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-[#F5F5F5]">Execute Reproducible XAUUSD Event Study (5 Predefined Windows)</h2>
                <p className="text-xs text-[#9298A5]">
                  Computes XAUUSD M15, USD DXY, 10Y Nominal/Real yields, Bootstrap 95% CI & Holm-Bonferroni corrected significance.
                </p>
              </div>
              <div className="flex gap-2">
                <select
                  value={studyEventId}
                  onChange={(e) => setStudyEventId(e.target.value)}
                  className="rounded-md border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5]"
                >
                  {data.calendar
                    .filter((c) => c.release_status === 'RELEASED')
                    .map((c) => (
                      <option key={c.event_id} value={c.event_id}>
                        {c.event_id} — {c.event_name}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    void runAction(`Running event study for ${studyEventId}`, async () => {
                      const res = await apiRequest<{ study: Record<string, any> }>('/api/emp008/event-studies/run', {
                        method: 'POST',
                        body: JSON.stringify({ eventId: studyEventId, interval: 'M15' }),
                      });
                      setSelectedStudy(res.study);
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#D4AF37] px-4 py-1.5 text-xs font-semibold text-[#08090D]"
                >
                  <Play className="h-3.5 w-3.5" />
                  Run Study
                </button>
              </div>
            </div>
          </div>

          {selectedStudy && (
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-mono text-xs text-[#F4D675]">
                  {selectedStudy.studyId} · Baseline Gold: {selectedStudy.preEventBaselinePrice} ({selectedStudy.priceType})
                </div>
                <div className="font-mono text-xs text-[#9298A5]">
                  Sample N={selectedStudy.sampleSize} · AdjP={selectedStudy.holmBonferroniAdjustedP ?? 'N/A'} · Meaningful: {String(selectedStudy.statisticallyMeaningful)}
                </div>
              </div>
              {selectedStudy.negativeFindingReason && (
                <div className="rounded-md border border-[#D4AF37]/30 bg-[#151922] px-3 py-2 text-xs text-[#F4D675]">
                  Mandatory Negative Finding Disclosure: {selectedStudy.negativeFindingReason}
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#292E38] text-[#9298A5]">
                      <th className="py-2 pr-3">Window</th>
                      <th className="py-2 pr-3">Simple %</th>
                      <th className="py-2 pr-3">Log %</th>
                      <th className="py-2 pr-3">DXY %</th>
                      <th className="py-2 pr-3">10Y Nom bps</th>
                      <th className="py-2 pr-3">10Y Real bps</th>
                      <th className="py-2 pr-3">Vol Ratio</th>
                      <th className="py-2">Spread Exp %</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#292E38]/60 font-mono tabular-nums">
                    {(selectedStudy.windows || []).map((w: any) => (
                      <tr key={w.windowName}>
                        <td className="py-2 pr-3 font-semibold text-[#F5F5F5]">
                          {w.windowName} [{w.offsetStartMin}..{w.offsetEndMin}m]
                        </td>
                        <td className="py-2 pr-3 text-[#F4D675]">{w.simpleReturnPct ?? 'NULL'}%</td>
                        <td className="py-2 pr-3 text-[#9298A5]">{w.logReturnPct ?? 'NULL'}%</td>
                        <td className="py-2 pr-3 text-[#9298A5]">{w.usdReturnPct ?? 'NULL'}%</td>
                        <td className="py-2 pr-3 text-[#9298A5]">{w.nominalYieldBps ?? 'NULL'}</td>
                        <td className="py-2 pr-3 text-[#9298A5]">{w.realYieldBps ?? 'NULL'}</td>
                        <td className="py-2 pr-3 text-[#F5F5F5]">{w.volatilityRatio ?? 'NULL'}x</td>
                        <td className="py-2 text-[#9298A5]">{w.spreadExpansionPct ?? 'NULL'}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SCREEN 8: ALERTS, 15 PEER CONTRACTS & 4 OFFICIAL REPORTS */}
      {screen === 'ALERTS_CONTRACTS_REPORTS' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[#F5F5F5]">4 Official Reports (CSV & PDF)</h2>
                <div className="flex flex-wrap gap-1.5">
                  {(['DAILY_ECONOMIC_INTELLIGENCE', 'HIGH_IMPACT_ALERT', 'POST_NEWS_IMPACT', 'WEEKLY_INTELLIGENCE'] as const).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() =>
                        void runAction(`Generating ${cat}`, async () => {
                          await apiRequest('/api/emp008/reports/generate', {
                            method: 'POST',
                            body: JSON.stringify({ category: cat }),
                          });
                        })
                      }
                      className="rounded border border-[#292E38] bg-[#151922] px-2.5 py-1 text-[11px] text-[#F4D675] hover:border-[#D4AF37]"
                    >
                      + {cat.split('_')[0]}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-2">
                {data.reports.map((r) => (
                  <div key={r.report_id} className="flex items-center justify-between rounded-md border border-[#292E38] bg-[#151922] p-2.5 text-xs">
                    <div>
                      <div className="font-semibold text-[#F5F5F5]">{r.title}</div>
                      <div className="font-mono text-[10px] text-[#9298A5]">{r.report_id} · {String(r.report_hash).slice(0, 14)}</div>
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => void downloadAuthFile(`/api/emp008/reports/${r.report_id}/csv`, `${r.report_id}.csv`)}
                        className="inline-flex items-center gap-1 rounded border border-[#292E38] bg-[#08090D] px-2 py-1 text-[11px] text-[#F5F5F5]"
                      >
                        <Download className="h-3 w-3" /> CSV
                      </button>
                      <button
                        type="button"
                        onClick={() => void downloadAuthFile(`/api/emp008/reports/${r.report_id}/pdf`, `${r.report_id}.pdf`)}
                        className="inline-flex items-center gap-1 rounded border border-[#292E38] bg-[#08090D] px-2 py-1 text-[11px] text-[#F4D675]"
                      >
                        <Download className="h-3 w-3" /> PDF
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[#F5F5F5]">15 Institutional Peer Contracts</h2>
                <button
                  type="button"
                  onClick={() =>
                    void runAction('Dispatching all 15 peer contracts', async () => {
                      await apiRequest('/api/emp008/contracts/dispatch', {
                        method: 'POST',
                        body: JSON.stringify({ eventId: 'EVT8-NFP-202602' }),
                      });
                    })
                  }
                  className="rounded-md bg-[#D4AF37] px-3 py-1 text-xs font-semibold text-[#08090D]"
                >
                  Dispatch 15 Contracts
                </button>
              </div>
              <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                {data.contracts.map((c) => (
                  <div key={c.contract_id} className="flex items-center justify-between rounded-md border border-[#292E38] bg-[#151922] px-3 py-2 text-xs">
                    <div>
                      <span className="font-mono font-semibold text-[#F4D675]">EMP-008 &rarr; {c.receiver_id}</span>
                      <div className="text-[11px] text-[#9298A5]">{c.delivery_state} · {c.acceptance_status}</div>
                    </div>
                    <span className="font-mono text-[10px] text-[#9298A5]">{String(c.payload_hash).slice(0, 10)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SCREEN 9: SECURITY, AUDIT, BACKUPS & 38 TESTS */}
      {screen === 'SECURITY_TESTS' && (() => {
        const latestStoredTs = data.tests
          .map((t) => String(t.execution_timestamp || ''))
          .filter(Boolean)
          .sort()
          .pop();
        return (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <div>
              <h2 className="text-sm font-semibold text-[#F5F5F5]">
                Executable 38-Test Suite ({passedTests}/{data.tests.length} PASS stored in DB) & Governance Controls
              </h2>
              <p className="text-xs text-[#9298A5]">
                Includes T01–T30 Mandatory Domain Tests + T31–T38 Security/RBAC/SSRF/Injection/Immutability/Firestore Checks
                {latestStoredTs ? ` · Last stored run: ${latestStoredTs}` : ' · Not yet executed'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  void runAction('Creating AES-256-GCM encrypted backup', async () => {
                    await apiRequest('/api/emp008/backup/create', { method: 'POST', body: '{}' });
                  })
                }
                className="rounded-md border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs text-[#F5F5F5]"
              >
                Create Encrypted Backup
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await apiRequest('/api/emp008/execute-order', { method: 'POST', body: JSON.stringify({ symbol: 'XAUUSD' }) });
                    setProhibitedCheck('UNEXPECTED ALLOW');
                  } catch (e) {
                    setProhibitedCheck(`Blocked as designed: ${e instanceof Error ? e.message : '403 Forbidden'}`);
                    await loadOverview();
                  }
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[#E34D59]/50 bg-[#151922] px-3 py-1.5 text-xs text-[#E34D59]"
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                Probe Prohibited 403 Guard
              </button>
              <button
                type="button"
                onClick={() =>
                  void runAction('Running full 38-test EMP-008 verification suite', async () => {
                    const res = await apiRequest<Record<string, any>>('/api/emp008/tests/run', { method: 'POST', body: '{}' });
                    setTestRunResult(res);
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-md bg-[#D4AF37] px-4 py-1.5 text-xs font-semibold text-[#08090D]"
              >
                <ClipboardCheck className="h-3.5 w-3.5" />
                Run All 38 Tests
              </button>
            </div>
          </div>

          {prohibitedCheck && (
            <div className="rounded-lg border border-[#22C55E]/40 bg-[#151922] px-4 py-2 text-xs text-[#22C55E]">
              {prohibitedCheck}
            </div>
          )}

          {testRunResult && (
            <div
              className={`rounded-lg border px-4 py-2 text-xs ${
                Number(testRunResult.failed || 0) > 0
                  ? 'border-[#E34D59]/50 bg-[#151922] text-[#E34D59]'
                  : 'border-[#D4AF37]/40 bg-[#151922] text-[#F4D675]'
              }`}
            >
              Fresh Live Run ({String(testRunResult.runId || 'N/A')}): {testRunResult.passed} / {testRunResult.total} PASS ({testRunResult.failed} FAIL)
              {testRunResult.durationMs !== undefined ? ` · ${testRunResult.durationMs}ms` : ''}
              {testRunResult.executedAt ? ` · ${String(testRunResult.executedAt)}` : ''}
              {' · '}Audit Chain Valid: {String(testRunResult.auditChain?.valid)}
            </div>
          )}

          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <div className="max-h-96 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#292E38] text-[#9298A5]">
                    <th className="py-2 pr-3">ID</th>
                    <th className="py-2 pr-3">Category · Objective</th>
                    <th className="py-2 pr-3">Verified Evidence</th>
                    <th className="py-2 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]/60">
                  {data.tests.map((t) => (
                    <tr key={t.test_id}>
                      <td className="py-2 pr-3 font-mono font-semibold text-[#F4D675]">{t.test_id}</td>
                      <td className="py-2 pr-3">
                        <div className="font-medium text-[#F5F5F5]">{t.objective}</div>
                        <div className="text-[11px] text-[#9298A5]">{t.category}</div>
                      </td>
                      <td className="py-2 pr-3 text-[11px] text-[#9298A5]">{t.evidence}</td>
                      <td className={`py-2 text-right font-mono font-bold ${t.status === 'PASS' ? 'text-[#22C55E]' : t.status === 'FAIL' ? 'text-[#E34D59]' : 'text-[#9298A5]'}`}>
                        {t.status}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
        );
      })()}
    </div>
  );
}
