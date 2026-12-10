/**
 * EMP-012 – Reusable Institutional Page Chrome, Engine Envelopes & Empty/Blocked States
 */
import React from 'react';
import { AlertTriangle, Lock, ShieldAlert } from 'lucide-react';
import type { EngineOutputEnvelope } from '../../../types/index';

export const KpiTile: React.FC<{
  label: string;
  value: string;
  hint?: string;
  tone?: 'gold' | 'green' | 'red' | 'amber' | 'neutral';
}> = ({ label, value, hint, tone = 'neutral' }) => {
  const colorClass =
    tone === 'gold'
      ? 'text-[#F4D675]'
      : tone === 'green'
        ? 'text-[#22C55E]'
        : tone === 'red'
          ? 'text-[#E34D59]'
          : tone === 'amber'
            ? 'text-[#F59E0B]'
            : 'text-[#F5F5F5]';

  return (
    <div className="rounded-lg border border-[#292E38] bg-[#151922] p-3.5">
      <div className="text-[11px] font-medium text-[#9298A5]">{label}</div>
      <div className={`font-mono-num mt-1 text-lg font-bold ${colorClass}`} dir="ltr">
        {value}
      </div>
      {hint && <div className="mt-1 text-[10px] text-[#9298A5]">{hint}</div>}
    </div>
  );
};

export const EngineEnvelopeCard: React.FC<{
  envelope?: EngineOutputEnvelope<any> | null;
  children?: React.ReactNode;
}> = ({ envelope, children }) => {
  if (!envelope) {
    return (
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-6 text-center text-xs text-[#9298A5]">
        Select or import a verified XAUUSD dataset to evaluate this quantitative engine.
      </div>
    );
  }

  const isBlocked = envelope.status === 'BLOCKED' || envelope.status === 'FAILED';
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#292E38] pb-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono-num text-xs font-bold text-[#D4AF37]">{envelope.engineCode}</span>
              <h3 className="text-sm font-bold text-[#F5F5F5]">{envelope.engineName}</h3>
            </div>
            <p className="mt-1 font-mono-num text-[11px] text-[#9298A5]" dir="ltr">
              Formula: {envelope.formulaDescription}
            </p>
          </div>
          <div className="flex items-center gap-3 text-[11px]">
            <span className="font-mono-num text-[#9298A5]">
              N={envelope.sampleSize} · Basis={envelope.dataBasis} · Unit={envelope.unit}
            </span>
            <span
              className={`rounded px-2 py-0.5 font-mono-num text-[10px] font-bold ${
                isBlocked
                  ? 'bg-[#E34D59]/20 text-[#E34D59]'
                  : envelope.warnings.length > 0
                    ? 'bg-[#F59E0B]/20 text-[#F59E0B]'
                    : 'bg-[#22C55E]/20 text-[#22C55E]'
              }`}
            >
              {envelope.status}
            </span>
          </div>
        </div>

        {envelope.blockingReasons.length > 0 && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-[#E34D59]/40 bg-[#E34D59]/10 p-3 text-xs text-[#E34D59]">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-bold">Calculation Blocked (Fail-Closed):</div>
              <ul className="mt-1 list-disc pl-4">
                {envelope.blockingReasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {envelope.warnings.length > 0 && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-[#F59E0B]/40 bg-[#F59E0B]/10 p-3 text-xs text-[#F59E0B]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              {envelope.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          </div>
        )}

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#9298A5]">
          <span className="font-mono-num" dir="ltr">
            Reproducibility Hash: {envelope.reproducibilityHash.slice(0, 20)}...
          </span>
          {envelope.edgeCasesTriggered.length > 0 && (
            <span className="font-mono-num text-[#F59E0B]">
              Edge Cases: {envelope.edgeCasesTriggered.join(', ')}
            </span>
          )}
        </div>
      </div>

      {children}
    </div>
  );
};

export const NoDatasetBanner: React.FC<{
  onLoadBenchmark: () => void;
  onGoUpload: () => void;
  loading: boolean;
}> = ({ onLoadBenchmark, onGoUpload, loading }) => (
  <div className="rounded-lg border border-[#D4AF37]/40 bg-[#11141B] p-6">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex items-start gap-3">
        <ShieldAlert className="mt-0.5 h-5 w-5 text-[#F4D675]" />
        <div>
          <h3 className="text-sm font-bold text-[#F5F5F5]">No Verified XAUUSD Quantitative Dataset Loaded</h3>
          <p className="mt-1 text-xs text-[#9298A5]">
            EMP-012 enforces zero fabricated market data. Upload your historical CSV/JSON trade log or load the deterministic 48-trade XAUUSD Cent Backtest Benchmark.
          </p>
        </div>
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onGoUpload}
          className="rounded-lg border border-[#292E38] bg-[#151922] px-3.5 py-2 text-xs font-semibold text-[#F5F5F5] hover:border-[#D4AF37]"
        >
          Upload Dataset (CSV/JSON)
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={onLoadBenchmark}
          className="rounded-lg bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
        >
          {loading ? 'Loading...' : 'Load Backtest Benchmark (48 Trades)'}
        </button>
      </div>
    </div>
  </div>
);
