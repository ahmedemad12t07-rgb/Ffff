/**
 * EMP-014 – Institutional UI Components & KPI Cards
 */
import React from 'react';
import { Info, AlertTriangle, ShieldAlert, CheckCircle2 } from 'lucide-react';

export const StatusLabel: React.FC<{
  tone: 'ok' | 'warn' | 'bad' | 'info' | 'muted';
  text: string;
}> = ({ tone, text }) => {
  const styles: Record<string, string> = {
    ok: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    warn: 'border-amber-400/40 bg-amber-500/10 text-amber-300',
    bad: 'border-[#E34D59]/50 bg-[#E34D59]/10 text-[#F28B93]',
    info: 'border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F4D675]',
    muted: 'border-[#292E38] bg-[#151922] text-[#9298A5]',
  };
  return (
    <span className={`inline-block border px-2 py-0.5 font-mono text-[11px] font-semibold tracking-wide ${styles[tone]}`}>
      {text}
    </span>
  );
};

export const KpiCard: React.FC<{
  label: string;
  value: string;
  sublabel?: string;
  tone?: 'default' | 'ok' | 'warn' | 'bad';
}> = ({ label, value, sublabel, tone = 'default' }) => {
  const accent =
    tone === 'ok'
      ? 'border-l-2 border-l-emerald-400'
      : tone === 'warn'
        ? 'border-l-2 border-l-amber-400'
        : tone === 'bad'
          ? 'border-l-2 border-l-[#E34D59]'
          : 'border-l-2 border-l-[#D4AF37]';
  return (
    <div className={`border border-[#292E38] bg-[#11141B] p-3.5 ${accent}`}>
      <div className="text-[11px] font-medium text-[#9298A5]">{label}</div>
      <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[#F5F5F5]" dir="ltr">
        {value}
      </div>
      {sublabel && <div className="mt-0.5 text-[11px] text-[#7D8596]">{sublabel}</div>}
    </div>
  );
};

export const StateBanner: React.FC<{
  type: 'info' | 'warn' | 'error' | 'success';
  title: string;
  detail: string;
}> = ({ type, title, detail }) => {
  const cfg = {
    info: { cls: 'border-[#D4AF37]/40 bg-[#151922] text-[#F4D675]', Icon: Info },
    warn: { cls: 'border-amber-500/40 bg-amber-500/10 text-amber-200', Icon: AlertTriangle },
    error: { cls: 'border-[#E34D59]/50 bg-[#E34D59]/10 text-[#F7A8AE]', Icon: ShieldAlert },
    success: { cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200', Icon: CheckCircle2 },
  }[type];
  const Icon = cfg.Icon;
  return (
    <div className={`flex items-start gap-3 border p-3.5 text-xs ${cfg.cls}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="mt-0.5 opacity-90">{detail}</div>
      </div>
    </div>
  );
};
