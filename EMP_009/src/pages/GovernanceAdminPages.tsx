import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  FileText,
  Lock,
  Play,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { apiRequest, getSessionToken } from '../../../src/lib/api';
import {
  firebaseAuth,
  signInWithFirebaseGooglePopup,
  syncEmp009MetadataToFirestore,
  testFirestoreConnection,
} from '../../../src/firebase';
import type { Emp009OverviewData, Emp009PageKey } from '../components/Emp009Types';

interface Props {
  pageKey: Emp009PageKey;
  data: Emp009OverviewData;
  onRefresh: () => Promise<void>;
  setNotice: (msg: string) => void;
}

export const GovernanceAdminPages: React.FC<Props> = ({ pageKey, data, onRefresh, setNotice }) => {
  const [busy, setBusy] = useState(false);

  // P24 Report Form
  const [reportType, setReportType] = useState<'EXECUTIVE_MACRO_BRIEF' | 'REGIME_QUANTITATIVE_REPORT' | 'SURPRISE_ATTRIBUTION_REPORT' | 'PIT_DATA_AUDIT_REPORT' | 'FULL_INSTITUTIONAL_DOSSIER'>('EXECUTIVE_MACRO_BRIEF');

  // P25 Review Gate Form
  const [reviewTargetType, setReviewTargetType] = useState<'GATE' | 'REGIME' | 'EXPERIMENT' | 'SYSTEM_VERSION'>('GATE');
  const [reviewTargetId, setReviewTargetId] = useState('GATE-16');
  const [reviewDecision, setReviewDecision] = useState<'APPROVED' | 'REJECTED'>('APPROVED');
  const [reviewRationale, setReviewRationale] = useState('Independent MGR-004 review of empirical outputs and PIT compliance.');

  // P26 Authority Self-Test State
  const [boundaryTests, setBoundaryTests] = useState<Array<{ endpoint: string; status: number; code: string; message: string }>>([]);

  // P28 Admin Config & Firestore Sync
  const [cfgSourceId, setCfgSourceId] = useState(data.adapters[0]?.sourceId || 'SRC-FRED');
  const [cfgEnabled, setCfgEnabled] = useState(true);
  const [cfgNotes, setCfgNotes] = useState('Verified offline credential slot reservation.');
  const [firestoreInfo, setFirestoreInfo] = useState<string>('');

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

  const downloadProtectedFile = async (url: string, filename: string) => {
    try {
      const token = getSessionToken();
      const res = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error((errBody as { error?: string }).error || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objUrl);
      setNotice(`Downloaded ${filename}`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Download error');
    }
  };

  // P24: Institutional Reports (JSON + Real PDF)
  if (pageKey === 'P24_REPORTS') {
    const e20 = data.engines.find((e) => e.engineId === 'ENGINE-020');
    return (
      <div className="space-y-4">
        <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#F4D675]">Institutional Macroeconomic Report Generator (P24)</h3>
              <p className="text-xs text-[#9298A5] mt-0.5">
                Produces deterministic JSON & real %PDF-1.4 reports classifying all 5 epistemologies (FACT, HYPOTHESIS, FORECAST, VALIDATED_FINDING, UNCONFIRMED_INFORMATION).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={reportType}
                onChange={(e) => setReportType(e.target.value as typeof reportType)}
                className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
              >
                <option value="EXECUTIVE_MACRO_BRIEF">EXECUTIVE_MACRO_BRIEF</option>
                <option value="REGIME_QUANTITATIVE_REPORT">REGIME_QUANTITATIVE_REPORT</option>
                <option value="SURPRISE_ATTRIBUTION_REPORT">SURPRISE_ATTRIBUTION_REPORT</option>
                <option value="PIT_DATA_AUDIT_REPORT">PIT_DATA_AUDIT_REPORT</option>
                <option value="FULL_INSTITUTIONAL_DOSSIER">FULL_INSTITUTIONAL_DOSSIER</option>
              </select>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  execAction(async () => {
                    const rep = await apiRequest<{ reportId: string }>('/api/emp009/reports/generate', {
                      method: 'POST',
                      body: JSON.stringify({ reportType, asOfIso: data.asOfIso, includeOptionalLlmSummary: false }),
                    });
                    setNotice(`Generated immutable report ${rep.reportId}`);
                  })
                }
                className="inline-flex items-center gap-1.5 rounded bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
              >
                <FileText className="h-3.5 w-3.5" />
                <span>Generate Report</span>
              </button>
            </div>
          </div>
          {e20 && (
            <div className="rounded border border-[#292E38] bg-[#08090D] p-2.5 text-[11px] text-[#9298A5]">
              ENGINE-020 Summary: {e20.summary}
            </div>
          )}
        </div>

        <div className="border border-[#292E38] bg-[#11141B] rounded-lg overflow-hidden">
          <div className="border-b border-[#292E38] px-4 py-2.5 text-xs font-bold text-[#F5F5F5]">
            Immutable Report Archive ({data.reports.length})
          </div>
          {data.reports.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#9298A5]">No reports generated yet. Click "Generate Report" above.</div>
          ) : (
            <div className="divide-y divide-[#292E38]">
              {data.reports.map((r) => {
                const rid = String(r.report_id);
                return (
                  <div key={rid} className="p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="font-mono font-bold text-[#F4D675]">
                        {rid} · {String(r.report_type)}
                      </div>
                      <div className="text-[11px] text-[#9298A5] font-mono mt-0.5">
                        AsOf: {String(r.as_of_iso)} · Model: {String(r.model_version)} · Demo={Number(r.is_demo) === 1 ? 'YES' : 'NO'} · Hash={String(r.report_hash).slice(0, 16)}...
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => downloadProtectedFile(`/api/emp009/reports/${encodeURIComponent(rid)}/export/json`, `${rid}.json`)}
                        className="inline-flex items-center gap-1 rounded border border-[#292E38] bg-[#151922] px-2.5 py-1 text-[11px] text-[#F5F5F5] hover:border-[#D4AF37]"
                      >
                        <Download className="h-3 w-3" />
                        <span>JSON</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadProtectedFile(`/api/emp009/reports/${encodeURIComponent(rid)}/export/pdf`, `${rid}.pdf`)}
                        className="inline-flex items-center gap-1 rounded border border-[#D4AF37]/50 bg-[#D4AF37]/10 px-2.5 py-1 text-[11px] font-semibold text-[#F4D675] hover:bg-[#D4AF37]/20"
                      >
                        <Download className="h-3 w-3" />
                        <span>PDF (%PDF-1.4)</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  // P25: Unified 45+ Tests & 17 Acceptance Gates
  if (pageKey === 'P25_TESTING_GATES') {
    const repairTests = data.testRegistry.filter((t) => t.suite_group === 'REPAIR_CORE');
    const legacyTests = data.testRegistry.filter((t) => t.suite_group !== 'REPAIR_CORE');

    return (
      <div className="space-y-4">
        <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[#F4D675]">Unified Verification Ledger: 5 Repair Suites, 40 Legacy IDs & 17 Acceptance Gates (P25)</h3>
            <p className="text-xs text-[#9298A5] mt-0.5">
              Zero fabricated passes: unprovided legacy definitions (TEST-001..025, EMP009-TEST-001..015) stay honestly marked BLOCKED.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              execAction(async () => {
                const res = await apiRequest<{ repairTests: Array<{ testId: string; status: string }> }>('/api/emp009/tests/run', {
                  method: 'POST',
                });
                const passCount = res.repairTests.filter((t) => t.status === 'PASS').length;
                setNotice(`Executed REPAIR-001..005 (${passCount}/5 PASS) & refreshed Gates 01..15.`);
              })
            }
            className="inline-flex items-center gap-1.5 rounded bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            <span>Execute REPAIR-001..005 & Evaluate Gates</span>
          </button>
        </div>

        {/* Repair Core */}
        <div className="border border-[#292E38] bg-[#11141B] rounded-lg overflow-hidden">
          <div className="border-b border-[#292E38] px-4 py-2.5 text-xs font-bold text-emerald-400">
            Executable Repair Verification Tests (REPAIR-001 .. REPAIR-005)
          </div>
          <div className="divide-y divide-[#292E38]">
            {repairTests.map((t) => (
              <div key={String(t.test_id)} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-mono font-bold text-[#F5F5F5]">
                    {String(t.test_id)} · {String(t.title)}
                  </div>
                  <div className="text-[11px] text-[#9298A5] font-mono">
                    Last Run: {String(t.last_run_at || 'Not yet run')} · Hash: {String(t.last_evidence_hash || 'N/A').slice(0, 16)}
                  </div>
                </div>
                <span
                  className={`font-mono text-[10px] px-2 py-0.5 rounded border ${
                    t.status === 'PASS'
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                      : t.status === 'FAIL'
                      ? 'border-red-500/40 bg-red-500/10 text-red-300'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                  }`}
                >
                  {String(t.status)}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* 17 Acceptance Gates + Independent Sign-off */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 border border-[#292E38] bg-[#11141B] rounded-lg overflow-hidden">
            <div className="border-b border-[#292E38] px-4 py-2.5 text-xs font-bold text-[#F5F5F5]">
              17 Institutional Acceptance Gates (Gate 16 & 17 Require Independent Auditor)
            </div>
            <div className="divide-y divide-[#292E38] max-h-96 overflow-y-auto">
              {data.acceptanceGates.map((g) => (
                <div key={String(g.gate_id)} className="px-4 py-2.5 flex items-start justify-between gap-3 text-xs">
                  <div>
                    <div className="font-mono font-bold text-[#F5F5F5]">
                      {String(g.gate_id)} · {String(g.title)}
                      {Number(g.requires_independent_auditor) === 1 && (
                        <span className="ml-2 text-[10px] text-amber-300">[INDEPENDENT_AUDIT_REQUIRED]</span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#9298A5] mt-0.5">{String(g.evidence_summary)}</div>
                  </div>
                  <span
                    className={`shrink-0 font-mono text-[10px] px-2 py-0.5 rounded border ${
                      g.status === 'PASS'
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                        : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                    }`}
                  >
                    {String(g.status)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-[#F4D675]">
              <ShieldCheck className="h-4 w-4" />
              <span>Independent Auditor Review (MGR-004)</span>
            </div>
            <p className="text-[11px] text-[#9298A5]">
              Enforces separation of duties (self-approval forbidden) and blocks GATE-17 certification while OFFLINE_BUILD_MODE = true.
            </p>
            <div className="space-y-2 text-xs">
              <select
                value={reviewTargetType}
                onChange={(e) => setReviewTargetType(e.target.value as typeof reviewTargetType)}
                className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]"
              >
                <option value="GATE">GATE</option>
                <option value="REGIME">REGIME</option>
                <option value="EXPERIMENT">EXPERIMENT</option>
                <option value="SYSTEM_VERSION">SYSTEM_VERSION</option>
              </select>
              <input
                value={reviewTargetId}
                onChange={(e) => setReviewTargetId(e.target.value)}
                placeholder="Target ID (e.g. GATE-16)"
                className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]"
              />
              <select
                value={reviewDecision}
                onChange={(e) => setReviewDecision(e.target.value as typeof reviewDecision)}
                className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]"
              >
                <option value="APPROVED">APPROVED</option>
                <option value="REJECTED">REJECTED</option>
              </select>
              <textarea
                rows={3}
                value={reviewRationale}
                onChange={(e) => setReviewRationale(e.target.value)}
                className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  execAction(async () => {
                    await apiRequest('/api/emp009/governance/review', {
                      method: 'POST',
                      body: JSON.stringify({
                        targetType: reviewTargetType,
                        targetId: reviewTargetId,
                        decision: reviewDecision,
                        rationale: reviewRationale,
                      }),
                    });
                    setNotice(`Independent review submitted for ${reviewTargetId}`);
                  })
                }
                className="w-full rounded bg-[#D4AF37] py-1.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
              >
                Submit Audit Decision
              </button>
            </div>
          </div>
        </div>

        {/* Legacy 40 IDs Honest Ledger */}
        <div className="border border-[#292E38] bg-[#11141B] rounded-lg overflow-hidden">
          <div className="border-b border-[#292E38] px-4 py-2.5 text-xs font-bold text-amber-300">
            Referenced Legacy Test IDs ({legacyTests.length} IDs Retained — Original Spec Definitions Absent → Honestly BLOCKED)
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2 p-3 max-h-64 overflow-y-auto">
            {legacyTests.map((t) => (
              <div key={String(t.test_id)} className="border border-[#292E38] bg-[#08090D] rounded p-2 text-[11px] font-mono">
                <div className="flex items-center justify-between">
                  <span className="text-[#F5F5F5] font-bold">{String(t.test_id)}</span>
                  <span className="text-amber-300">{String(t.status)}</span>
                </div>
                <div className="text-[10px] text-[#9298A5] truncate mt-0.5">{String(t.original_definition_status)}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // P26: ENGINE-020 Audit Chain & Strict Authority Boundary Guard
  if (pageKey === 'P26_AUDIT') {
    const endpoints = [
      '/api/emp009/execute-order',
      '/api/emp009/recommend-trade',
      '/api/emp009/risk/override',
      '/api/emp009/set-sl-tp',
      '/api/emp009/lot-sizing',
    ];

    const runAuthoritySelfTest = async () => {
      setBusy(true);
      try {
        const token = getSessionToken();
        const outcomes: Array<{ endpoint: string; status: number; code: string; message: string }> = [];
        for (const ep of endpoints) {
          const res = await fetch(ep, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ instrument: 'XAUUSD', testProbe: true }),
          });
          const body = (await res.json().catch(() => ({}))) as { error_code?: string; error?: string };
          outcomes.push({
            endpoint: ep,
            status: res.status,
            code: body.error_code || 'UNKNOWN',
            message: body.error || '',
          });
        }
        setBoundaryTests(outcomes);
        setNotice(`Verified ${outcomes.filter((o) => o.status === 403).length}/5 prohibited routes return HTTP 403.`);
        await onRefresh();
      } finally {
        setBusy(false);
      }
    };

    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-3.5">
            <div className="text-[11px] font-mono text-[#9298A5]">SHA-256 HASH CHAIN INTEGRITY</div>
            <div className={`mt-1 text-lg font-bold font-mono ${data.auditChain.valid ? 'text-emerald-400' : 'text-red-400'}`}>
              {data.auditChain.valid ? 'VERIFIED_INTACT' : 'BROKEN_CHAIN'}
            </div>
            <div className="text-[11px] text-[#9298A5] mt-1 font-mono">Total Immutable Entries: {data.auditChain.totalEntries}</div>
          </div>
          <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-3.5">
            <div className="text-[11px] font-mono text-[#9298A5]">TRADING & RISK AUTHORITY</div>
            <div className="mt-1 text-lg font-bold font-mono text-red-400">NONE (HTTP 403)</div>
            <div className="text-[11px] text-[#9298A5] mt-1">No orders, no signals, no SL/TP, no MGR-003 override</div>
          </div>
          <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-3.5 flex items-center justify-between">
            <div>
              <div className="text-[11px] font-mono text-[#9298A5]">AUTHORITY GUARD PROBE</div>
              <div className="text-xs text-[#F5F5F5] mt-1">Verify all 5 blocked routes</div>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={runAuthoritySelfTest}
              className="rounded bg-red-500/20 border border-red-500/40 px-3 py-1.5 text-xs font-bold text-red-300 hover:bg-red-500/30"
            >
              Test 403 Guards
            </button>
          </div>
        </div>

        {boundaryTests.length > 0 && (
          <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-3 space-y-1.5">
            <div className="text-xs font-bold text-[#F4D675]">Live Server Authority Guard Responses</div>
            {boundaryTests.map((b) => (
              <div key={b.endpoint} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-[11px] font-mono">
                <span className="text-[#F5F5F5]">{b.endpoint}</span>
                <span className={b.status === 403 ? 'text-emerald-400' : 'text-red-400'}>
                  HTTP {b.status} · {b.code}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="border border-[#292E38] bg-[#11141B] rounded-lg overflow-hidden">
          <div className="border-b border-[#292E38] px-4 py-2.5 text-xs font-bold text-[#F5F5F5]">
            Immutable Hash-Chained Audit Ledger (Latest 50)
          </div>
          <div className="divide-y divide-[#292E38] max-h-96 overflow-y-auto">
            {data.auditEvidence.map((a) => (
              <div key={String(a.audit_id)} className="px-4 py-2 text-[11px] font-mono flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-[#F4D675] font-bold">#{String(a.seq_id)}</span>{' '}
                  <span className="text-[#F5F5F5]">{String(a.action)}</span>{' '}
                  <span className="text-[#9298A5]">({String(a.entity_type)}:{String(a.entity_id)})</span>
                </div>
                <div className="text-[#9298A5]">
                  {String(a.actor_role)} · {String(a.entry_hash).slice(0, 14)}... · {String(a.created_at)}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // P27: Institutional Peer Integration Contracts
  if (pageKey === 'P27_CONTRACTS') {
    return (
      <div className="space-y-4">
        <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[#F4D675]">Peer Institutional Integration Contracts (P27)</h3>
            <p className="text-xs text-[#9298A5] mt-0.5">
              Reads live workspace SQLite availability: verifies and delivers packets to EMP-008, EMP-005, EMP-007, EMP-010, EMP-014, EMP-015, MGR-001, MGR-003, MGR-004, and CEO-001 without fabricating missing peers.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              execAction(async () => {
                const res = await apiRequest<{ contracts: Array<unknown> }>('/api/emp009/contracts/dispatch', {
                  method: 'POST',
                  body: JSON.stringify({ asOfIso: data.asOfIso }),
                });
                setNotice(`Dispatched ${res.contracts.length} institutional contract packets.`);
              })
            }
            className="inline-flex items-center gap-1.5 rounded bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            <span>Dispatch Peer Contracts</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {data.integrationMessages.map((m) => (
            <div key={String(m.message_id)} className="border border-[#292E38] bg-[#11141B] rounded-lg p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-bold text-[#F4D675]">
                  {String(m.peer_id)} · {String(m.direction)}
                </span>
                <span
                  className={`font-mono text-[10px] px-2 py-0.5 rounded border ${
                    m.delivery_status === 'DELIVERED'
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                      : m.delivery_status === 'BLOCKED'
                      ? 'border-red-500/40 bg-red-500/10 text-red-300'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                  }`}
                >
                  {String(m.delivery_status)}
                </span>
              </div>
              <div className="text-xs text-[#F5F5F5]">{String(m.summary)}</div>
              <div className="text-[10px] font-mono text-[#9298A5]">
                {String(m.contract_version)} · Hash: {String(m.payload_hash).slice(0, 14)}... · {String(m.created_at)}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // P28: Admin Source Config, 18 Collections DB Inspection, Firestore Sync & Ops Monitoring
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-3">
          <div className="flex items-center gap-2 text-xs font-bold text-[#F4D675]">
            <Lock className="h-4 w-4" />
            <span>Institution Admin Source Governance (No Client Secrets)</span>
          </div>
          <div className="space-y-2 text-xs">
            <select
              value={cfgSourceId}
              onChange={(e) => setCfgSourceId(e.target.value)}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-[#F5F5F5]"
            >
              {data.adapters.map((a) => (
                <option key={a.sourceId} value={a.sourceId}>
                  {a.sourceId} — {a.providerName} ({a.connectionStatus})
                </option>
              ))}
            </select>
            <label className="flex items-center gap-2 text-xs text-[#F5F5F5]">
              <input
                type="checkbox"
                checked={cfgEnabled}
                onChange={(e) => setCfgEnabled(e.target.checked)}
                className="accent-[#D4AF37]"
              />
              <span>Adapter Enabled in Institutional Registry</span>
            </label>
            <input
              value={cfgNotes}
              onChange={(e) => setCfgNotes(e.target.value)}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                execAction(async () => {
                  await apiRequest('/api/emp009/admin/sources/config', {
                    method: 'POST',
                    body: JSON.stringify({ sourceId: cfgSourceId, enabled: cfgEnabled, notes: cfgNotes }),
                  });
                  setNotice(`Updated admin governance metadata for ${cfgSourceId}`);
                })
              }
              className="rounded bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
            >
              Save Admin Source Metadata
            </button>
          </div>
        </div>

        <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-3">
          <div className="flex items-center gap-2 text-xs font-bold text-[#F4D675]">
            <Database className="h-4 w-4" />
            <span>Firestore Rules Sync & Cloud Readiness</span>
          </div>
          <p className="text-xs text-[#9298A5]">
            SQLite holds primary operational persistence. Verified Firebase users may sync EMP-009 system version metadata to Firestore under deployed Eight-Pillar ABAC rules.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                const res = await testFirestoreConnection();
                setFirestoreInfo(`${res.connected ? 'CONNECTED' : 'UNREACHABLE'}: ${res.message} (project=${res.projectId})`);
              }}
              className="rounded border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs text-[#F5F5F5] hover:border-[#D4AF37]"
            >
              Check Firestore Connection
            </button>
            {!firebaseAuth.currentUser && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    await signInWithFirebaseGooglePopup();
                    setFirestoreInfo('Signed in to Firebase Auth.');
                  } catch (err) {
                    setFirestoreInfo(err instanceof Error ? err.message : 'Sign-in cancelled');
                  }
                }}
                className="rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-1.5 text-xs text-[#F4D675]"
              >
                Firebase Sign-In
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                try {
                  const res = await syncEmp009MetadataToFirestore('emp009_system_versions', 'EMP009-V3-0-0', {
                    versionId: 'EMP009-V3-0-0',
                    modelVersion: data.identity.modelVersion,
                    specVersion: data.identity.specVersion,
                    exactEngineCount: data.exactEngineCount,
                    offlineBuildMode: data.offlineBuildMode,
                    approvalStatus: 'PENDING_REVIEW',
                  });
                  setFirestoreInfo(res.synced ? 'Synced EMP-009 version metadata to Firestore.' : res.reason || 'Skipped');
                } catch (err) {
                  setFirestoreInfo(err instanceof Error ? err.message : 'Sync failed');
                }
              }}
              className="rounded bg-[#151922] border border-[#292E38] px-3 py-1.5 text-xs text-[#F5F5F5] hover:border-[#D4AF37]"
            >
              Sync Version to Firestore
            </button>
          </div>
          {firestoreInfo && <div className="rounded border border-[#292E38] bg-[#08090D] p-2 text-[11px] font-mono text-[#F4D675]">{firestoreInfo}</div>}
        </div>
      </div>

      {/* 18 Collections Matrix */}
      <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-2.5">
        <div className="text-xs font-bold text-[#F5F5F5]">18 Persistent SQLite & Firestore-Mirrored Collections</div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {Object.entries(data.collectionCounts).map(([tbl, count]) => (
            <div key={tbl} className="border border-[#292E38] bg-[#08090D] rounded p-2 text-[11px] font-mono">
              <div className="text-[#9298A5] truncate" title={tbl}>
                {tbl.replace('emp009_', '')}
              </div>
              <div className="text-sm font-bold text-[#F4D675] tabular-nums">{count}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Operational Monitoring & MGR-001 Escalations */}
      <div className="border border-[#292E38] bg-[#11141B] rounded-lg overflow-hidden">
        <div className="border-b border-[#292E38] px-4 py-2.5 flex items-center justify-between text-xs">
          <span className="font-bold text-[#F5F5F5] inline-flex items-center gap-1.5">
            <Terminal className="h-3.5 w-3.5 text-[#D4AF37]" />
            <span>Operational Monitoring & MGR-001 Escalations</span>
          </span>
          <span className="font-mono text-amber-300">Tainted Blocked: {data.monitoring.taintedOutputBlockedCount}</span>
        </div>
        <div className="divide-y divide-[#292E38] max-h-72 overflow-y-auto">
          {data.monitoring.recentLogs.length === 0 ? (
            <div className="p-4 text-xs text-[#9298A5]">No operational alerts recorded yet.</div>
          ) : (
            data.monitoring.recentLogs.map((l) => (
              <div key={String(l.log_id)} className="px-4 py-2 text-[11px] font-mono flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className={l.level === 'CRITICAL' ? 'text-red-400 font-bold' : l.level === 'WARN' ? 'text-amber-300' : 'text-emerald-300'}>
                    [{String(l.level)}]
                  </span>{' '}
                  <span className="text-[#F5F5F5]">{String(l.component)}</span>: {String(l.message)}
                </div>
                <div className="text-[#9298A5]">
                  {Number(l.escalated_to_mgr001) === 1 && <span className="text-red-300 mr-2">[ESCALATED_MGR-001]</span>}
                  {String(l.created_at)}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
