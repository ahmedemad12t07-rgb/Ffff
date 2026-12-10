import React from 'react';
import { Play, AlertTriangle, CheckCircle2, Database } from 'lucide-react';
import type { Emp009OverviewData } from './Emp009Types';

interface Props {
  engine: Emp009OverviewData['engines'][number];
  observations: Array<Record<string, unknown>>;
  indicators: Array<Record<string, unknown>>;
  onReRun: (engineId: string) => Promise<void>;
  busy: boolean;
}

export const EngineDetailPanel: React.FC<Props> = ({
  engine,
  observations,
  indicators,
  onReRun,
  busy,
}) => {
  const relatedIndicators = indicators.filter((i) => String(i.engine_id) === engine.engineId);
  const indicatorIds = new Set(relatedIndicators.map((i) => String(i.indicator_id)));
  const relatedObs = observations.filter((o) => indicatorIds.has(String(o.indicator_id)));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border border-[#292E38] bg-[#11141B] p-4 rounded-lg">
        <div>
          <div className="flex items-center gap-2 text-xs text-[#D4AF37] font-mono">
            <span>{engine.engineId}</span>
            <span>·</span>
            <span>{engine.domain}</span>
            <span>·</span>
            <span>{engine.lifecycleState}</span>
          </div>
          <h2 className="mt-1 text-lg font-bold text-[#F5F5F5]">{engine.engineName}</h2>
          <p className="mt-1 text-xs text-[#9298A5]">{engine.summary}</p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`px-2.5 py-1 text-[11px] font-mono rounded border ${
              engine.dataStatus === 'DEMO'
                ? 'border-amber-600/50 bg-amber-950/30 text-amber-300'
                : engine.dataStatus === 'VERIFIED'
                ? 'border-emerald-600/50 bg-emerald-950/30 text-emerald-300'
                : 'border-red-600/50 bg-red-950/30 text-red-300'
            }`}
          >
            DATA: {engine.dataStatus}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => onReRun(engine.engineId)}
            className="inline-flex items-center gap-1.5 rounded border border-[#D4AF37] bg-[#D4AF37]/15 px-3 py-1.5 text-xs font-semibold text-[#F4D675] hover:bg-[#D4AF37]/25 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            <span>Execute {engine.engineId}</span>
          </button>
        </div>
      </div>

      {/* Findings Table (Classified) */}
      <div className="border border-[#292E38] bg-[#11141B] rounded-lg overflow-hidden">
        <div className="border-b border-[#292E38] px-4 py-2.5 text-xs font-bold text-[#F5F5F5]">
          Classified Analytical Findings
        </div>
        <div className="divide-y divide-[#292E38]">
          {engine.findings.map((f, i) => (
            <div key={i} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 text-xs">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-[#292E38] bg-[#08090D] text-[#D4AF37]">
                    {f.classification}
                  </span>
                  <span className="font-semibold text-[#F5F5F5]">{f.label}</span>
                </div>
                <p className="mt-1 text-[#9298A5]">{f.detail}</p>
              </div>
              <div className="font-mono text-sm font-semibold text-[#F5F5F5] tabular-nums shrink-0" dir="ltr">
                {f.value}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Metrics Grid */}
      <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4">
        <h3 className="text-xs font-bold text-[#F5F5F5] mb-3">Engine Telemetry & Provenance Metrics</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {Object.entries(engine.metrics).map(([k, v]) => (
            <div key={k} className="border border-[#292E38] bg-[#08090D] rounded px-3 py-2">
              <div className="text-[10px] font-mono text-[#9298A5] truncate">{k}</div>
              <div className="mt-1 text-xs font-mono font-semibold text-[#F5F5F5] tabular-nums" dir="ltr">
                {v === null ? 'UNAVAILABLE' : String(v)}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Underlying PIT Observations */}
      <div className="border border-[#292E38] bg-[#11141B] rounded-lg overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#292E38] px-4 py-2.5 text-xs font-bold text-[#F5F5F5]">
          <span className="inline-flex items-center gap-1.5">
            <Database className="h-3.5 w-3.5 text-[#D4AF37]" />
            Point-in-Time Series Mapped to {engine.engineId} ({relatedObs.length})
          </span>
          <span className="font-mono text-[10px] text-[#9298A5]">Hash: {engine.reproducibilityHash.slice(0, 16)}…</span>
        </div>
        {relatedObs.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-[#9298A5]">
            No direct PIT observations mapped in current filter window.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#292E38] bg-[#08090D] text-[10px] font-mono text-[#9298A5]">
                <tr>
                  <th className="px-3 py-2">Indicator</th>
                  <th className="px-3 py-2 text-right">First Print</th>
                  <th className="px-3 py-2">Period</th>
                  <th className="px-3 py-2">Vintage</th>
                  <th className="px-3 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#292E38] font-mono">
                {relatedObs.map((o) => (
                  <tr key={String(o.data_id)} className="hover:bg-[#151922]">
                    <td className="px-3 py-2 text-[#F5F5F5]">{String(o.indicator_id)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-[#F4D675]">
                      {Number(o.original_release_value).toFixed(2)} {String(o.unit)}
                    </td>
                    <td className="px-3 py-2 text-[#9298A5]">{String(o.observation_period)}</td>
                    <td className="px-3 py-2 text-[#9298A5]">{String(o.data_vintage)}</td>
                    <td className="px-3 py-2">
                      <span className="text-amber-300">{String(o.data_status)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Limitations */}
      <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4">
        <div className="flex items-center gap-2 text-xs font-bold text-[#F5F5F5] mb-2">
          {engine.limitations.length > 0 ? (
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
          )}
          <span>Governance Limitations & Boundary Disclosures</span>
        </div>
        <ul className="space-y-1 text-xs text-[#9298A5] list-disc list-inside">
          {engine.limitations.map((l, idx) => (
            <li key={idx}>{l}</li>
          ))}
        </ul>
      </div>
    </div>
  );
};
