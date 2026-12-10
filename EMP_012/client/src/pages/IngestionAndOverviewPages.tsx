/**
 * EMP-012 Pages 1–4:
 * 1. Executive Quantitative Dashboard
 * 2. Dataset Upload & Validation Center (Preview -> Confirm)
 * 3. XAUUSD & Cent Account Specification Registry
 * 4. Data Cleaning & Normalization Log
 */
import React, { useState } from 'react';
import { apiRequest } from '../../../../src/lib/api';
import { EquityUnderwaterChartSvg } from '../components/QuantCharts';
import { EngineEnvelopeCard, KpiTile, NoDatasetBanner } from '../components/PageHeaderAndStates';

export const ExecutiveDashboardView: React.FC<{
  overview: any;
  loading: boolean;
  onLoadBenchmark: () => void;
  onNavigatePage: (id: string) => void;
}> = ({ overview, loading, onLoadBenchmark, onNavigatePage }) => {
  if (!overview?.hasDataset || !overview?.analysis) {
    return (
      <NoDatasetBanner
        onLoadBenchmark={onLoadBenchmark}
        onGoUpload={() => onNavigatePage('dataset-upload-validation')}
        loading={loading}
      />
    );
  }

  const e = overview.analysis.engines;
  const eng1 = e.ENGINE_001.metrics;
  const eng3 = e.ENGINE_003.metrics;
  const eng6 = e.ENGINE_006.metrics;
  const eng10 = e.ENGINE_010.metrics;
  const eng11 = e.ENGINE_011.metrics;
  const eng12 = e.ENGINE_012.metrics;
  const eng19 = e.ENGINE_019.metrics;
  const eng29 = e.ENGINE_029.metrics;
  const eng30 = e.ENGINE_030.metrics;

  const passedGates = overview.analysis.gates.filter((g: any) => g.automatedStatus === 'PASS').length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        <KpiTile
          label="Net Expectancy / Trade"
          value={eng3.netExpectancyPerTrade !== null ? `${eng3.netExpectancyPerTrade} USC` : 'UNKNOWN'}
          hint={`Gross: ${eng3.grossExpectancyPerTrade ?? 'N/A'}`}
          tone={(eng3.netExpectancyPerTrade ?? 0) > 0 ? 'green' : 'red'}
        />
        <KpiTile
          label="Profit Factor (Net)"
          value={eng1.profitFactorNet !== null ? `${eng1.profitFactorNet}` : 'UNDEFINED'}
          hint={`Win Rate: ${((eng3.winRate ?? 0) * 100).toFixed(1)}%`}
          tone={(eng1.profitFactorNet ?? 0) >= 1.25 ? 'gold' : 'amber'}
        />
        <KpiTile
          label="Max Drawdown %"
          value={eng6.maxDrawdownPct !== null ? `${eng6.maxDrawdownPct.toFixed(2)}%` : 'N/A'}
          hint={`Abs: ${eng6.maxDrawdownAbs ?? 0} USC`}
          tone={(eng6.maxDrawdownPct ?? 100) <= 20 ? 'green' : 'red'}
        />
        <KpiTile
          label="Risk of Ruin (50%)"
          value={`${(eng10.ruinAt50Pct * 100).toFixed(2)}%`}
          hint={`P95 MC DD: ${eng10.p95MaxDrawdownPct}%`}
          tone={eng10.ruinAt50Pct <= 0.05 ? 'green' : 'red'}
        />
        <KpiTile
          label="VaR 95% / CVaR 95%"
          value={`${eng11.primaryHistoricalVarLoss ?? 'N/A'} / ${eng12.primaryHistoricalCvarLoss ?? 'N/A'}`}
          hint="Discrete coherent ES >= VaR"
          tone="gold"
        />
        <KpiTile
          label="Gates & Recalc Audit"
          value={`${passedGates}/16 · ${eng29.reconciliationVerdict}`}
          hint={`Overfit Risk: ${eng19.overfittingRiskScore}/100`}
          tone={eng29.reconciliationVerdict === 'PASS' ? 'green' : 'red'}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-bold text-[#F4D675]">Equity & Underwater Drawdown Trajectory</h3>
            <span className="font-mono-num text-[11px] text-[#9298A5]">
              Scope: {overview.dataset.dataScope} · N={overview.dataset.tradeCount}
            </span>
          </div>
          <EquityUnderwaterChartSvg points={eng6.underwaterCurve} />
        </div>

        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
          <h3 className="text-xs font-bold text-[#F4D675]">ENG-030 Executive Release Dossier</h3>
          <div className="mt-3 space-y-2 text-xs">
            <div className="flex justify-between border-b border-[#292E38] pb-1.5">
              <span className="text-[#9298A5]">Verdict</span>
              <span className="font-mono-num font-bold text-[#F4D675]">{eng30.executiveVerdict}</span>
            </div>
            <div className="flex justify-between border-b border-[#292E38] pb-1.5">
              <span className="text-[#9298A5]">Cent Spec Status</span>
              <span className="font-mono-num text-[#22C55E]">{overview.spec?.validationStatus ?? 'UNVERIFIED'}</span>
            </div>
            <div className="flex justify-between border-b border-[#292E38] pb-1.5">
              <span className="text-[#9298A5]">Dataset SHA-256</span>
              <span className="font-mono-num text-[#F5F5F5]">{overview.dataset.datasetHash.slice(0, 14)}...</span>
            </div>
            <div className="flex justify-between border-b border-[#292E38] pb-1.5">
              <span className="text-[#9298A5]">Escalation Needed</span>
              <span className={eng30.escalationRequired ? 'text-[#F59E0B]' : 'text-[#22C55E]'}>
                {eng30.escalationRequired ? `YES (${eng30.escalationReasons.length})` : 'NO'}
              </span>
            </div>
          </div>
          {eng30.escalationReasons.length > 0 && (
            <div className="mt-3 max-h-28 overflow-y-auto rounded bg-[#08090D] p-2 text-[11px] text-[#F59E0B]">
              {eng30.escalationReasons.map((r: string, i: number) => (
                <div key={i}>• {r}</div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export const DatasetUploadCenterView: React.FC<{
  specs: any[];
  onDatasetImported: () => void;
}> = ({ specs, onDatasetImported }) => {
  const [name, setName] = useState('XAUUSD_M15_Upload');
  const [strategyId, setStrategyId] = useState('STRAT_XAU_V3');
  const [timeframe, setTimeframe] = useState<'M15' | 'H1' | 'H4'>('M15');
  const [dataScope, setDataScope] = useState<'BACKTEST' | 'DEMO'>('BACKTEST');
  const [accountCurrency, setAccountCurrency] = useState<'USC' | 'USD'>('USC');
  const [initialEquity, setInitialEquity] = useState(10000);
  const [specId, setSpecId] = useState(specs[0]?.specId || '');
  const [format, setFormat] = useState<'CSV' | 'JSON'>('CSV');
  const [rawContent, setRawContent] = useState(
    'tradeId,symbol,timeframe,side,openTime,closeTime,openPrice,closePrice,volumeLots,grossPnl,netPnl,commission,spreadCost,slippageCost,costTag,initialRiskAmount,dataScope,datasetCurrency\n' +
      'T1,XAUUSD,M15,BUY,2025-02-01T08:00:00Z,2025-02-01T08:45:00Z,2650.0,2654.0,0.1,200,185,5,8,2,ACTUAL,100,BACKTEST,USC\n' +
      'T2,XAUUSD,M15,SELL,2025-02-01T10:00:00Z,2025-02-01T10:30:00Z,2655.0,2657.0,0.1,-90,-105,5,8,2,ACTUAL,100,BACKTEST,USC\n' +
      'T3,XAUUSD,M15,BUY,2025-02-01T12:00:00Z,2025-02-01T12:40:00Z,2652.0,2656.5,0.1,225,210,5,8,2,ACTUAL,100,BACKTEST,USC'
  );
  const [preview, setPreview] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const runPreviewOrConfirm = async (confirmImport: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<any>('/api/v1/emp012/datasets/upload', {
        method: 'POST',
        body: JSON.stringify({
          name,
          strategyId,
          timeframe,
          dataScope,
          accountCurrency,
          initialEquity: Number(initialEquity),
          specId: specId || specs[0]?.specId || 'MISSING',
          format,
          rawContent,
          confirmImport,
        }),
      });
      setPreview(res);
      if (confirmImport) onDatasetImported();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <h3 className="text-sm font-bold text-[#F4D675]">Two-Step Verified Dataset Upload (Preview → Confirm)</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Dataset Name" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]" />
          <input value={strategyId} onChange={(e) => setStrategyId(e.target.value)} placeholder="Strategy ID" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]" />
          <select value={timeframe} onChange={(e) => setTimeframe(e.target.value as any)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]">
            <option value="M15">M15</option>
            <option value="H1">H1</option>
            <option value="H4">H4</option>
          </select>
          <select value={dataScope} onChange={(e) => setDataScope(e.target.value as any)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]">
            <option value="BACKTEST">BACKTEST</option>
            <option value="DEMO">DEMO</option>
          </select>
          <select value={specId || specs[0]?.specId || ''} onChange={(e) => setSpecId(e.target.value)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]">
            <option value="">Select Verified Spec...</option>
            {specs.map((s) => (
              <option key={s.specId} value={s.specId}>
                {s.specId} ({s.validationStatus})
              </option>
            ))}
          </select>
          <input type="number" value={initialEquity} onChange={(e) => setInitialEquity(Number(e.target.value))} placeholder="Initial Capital" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]" />
        </div>

        <div className="mt-3 flex items-center gap-3 text-xs">
          <label className="text-[#9298A5]">Format:</label>
          <select value={format} onChange={(e) => setFormat(e.target.value as any)} className="rounded border border-[#292E38] bg-[#08090D] px-2 py-1 text-xs">
            <option value="CSV">CSV</option>
            <option value="JSON">JSON</option>
          </select>
          <label className="text-[#9298A5]">Currency:</label>
          <select value={accountCurrency} onChange={(e) => setAccountCurrency(e.target.value as any)} className="rounded border border-[#292E38] bg-[#08090D] px-2 py-1 text-xs">
            <option value="USC">USC (Cent)</option>
            <option value="USD">USD</option>
          </select>
        </div>

        <textarea
          rows={6}
          value={rawContent}
          onChange={(e) => setRawContent(e.target.value)}
          className="mt-3 w-full rounded border border-[#292E38] bg-[#08090D] p-2.5 font-mono-num text-[11px] text-[#F5F5F5]"
          dir="ltr"
        />

        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => runPreviewOrConfirm(false)}
            className="rounded-lg border border-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#F4D675] hover:bg-[#D4AF37]/10"
          >
            1. Preview & Validate Schema
          </button>
          <button
            type="button"
            disabled={busy || !preview?.readyToConfirm}
            onClick={() => runPreviewOrConfirm(true)}
            className="rounded-lg bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#08090D] disabled:opacity-40"
          >
            2. Confirm & Version Import
          </button>
        </div>

        {error && <div className="mt-3 rounded bg-[#E34D59]/15 p-2.5 text-xs text-[#E34D59]">{error}</div>}
        {preview?.validationReport && (
          <div className="mt-3 rounded border border-[#292E38] bg-[#08090D] p-3 font-mono-num text-xs">
            <div>
              Valid: <strong className={preview.validationReport.validForImport ? 'text-[#22C55E]' : 'text-[#E34D59]'}>{String(preview.validationReport.validForImport)}</strong> · Accepted: {preview.validationReport.acceptedRows}/{preview.validationReport.totalInputRows} · Duplicates: {preview.validationReport.duplicateTradeIds.length} · Currency Mismatches: {preview.validationReport.currencyMismatchesCount} · SHA-256: {preview.validationReport.normalizedSha256.slice(0, 18)}...
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export const XauusdSpecRegistryView: React.FC<{
  specs: any[];
  onSpecCreated: () => void;
}> = ({ specs, onSpecCreated }) => {
  const [brokerName, setBrokerName] = useState('Exness Cent Reference');
  const [accountType, setAccountType] = useState<'CENT' | 'STANDARD' | 'UNKNOWN'>('CENT');
  const [accountCurrency, setAccountCurrency] = useState<'USC' | 'USD' | 'UNKNOWN'>('USC');
  const [contractSizeOz, setContractSizeOz] = useState('1');
  const [tickSize, setTickSize] = useState('0.01');
  const [tickValueAccount, setTickValueAccount] = useState('1');
  const [pipSize, setPipSize] = useState('0.1');
  const [centConversionFactor, setCentConversionFactor] = useState('100');
  const [isVerified, setIsVerified] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);

  const handleSave = async () => {
    setMsg(null);
    const res = await apiRequest<any>('/api/v1/emp012/specs', {
      method: 'POST',
      body: JSON.stringify({
        brokerName,
        accountType,
        accountCurrency,
        instrument: 'XAUUSD',
        contractSizeOz: contractSizeOz ? Number(contractSizeOz) : null,
        tickSize: tickSize ? Number(tickSize) : null,
        tickValueAccount: tickValueAccount ? Number(tickValueAccount) : null,
        pipSize: pipSize ? Number(pipSize) : null,
        pipValuePerLotAccount: tickValueAccount ? Number(tickValueAccount) * 10 : null,
        centConversionFactor: centConversionFactor ? Number(centConversionFactor) : null,
        verifiedSource: 'MANUAL_SPEC_REGISTRY_UI',
        isVerified,
      }),
    });
    setMsg(`Registered ${res.spec.specId} (${res.spec.validationStatus})`);
    onSpecCreated();
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <h3 className="text-sm font-bold text-[#F4D675]">XAUUSD & Cent Account Specification Registry (Fail-Closed)</h3>
        <p className="mt-1 text-xs text-[#9298A5]">
          EMP-012 NEVER infers Cent scale from label &quot;Cent&quot; alone. Missing contractSize, tickSize, tickValue, or centConversionFactor forces BLOCKED_UNVERIFIED.
        </p>
        <div className="mt-3 grid gap-2.5 sm:grid-cols-4">
          <input value={brokerName} onChange={(e) => setBrokerName(e.target.value)} placeholder="Broker" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs" />
          <select value={accountType} onChange={(e) => setAccountType(e.target.value as any)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs">
            <option value="CENT">CENT</option>
            <option value="STANDARD">STANDARD</option>
            <option value="UNKNOWN">UNKNOWN</option>
          </select>
          <select value={accountCurrency} onChange={(e) => setAccountCurrency(e.target.value as any)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs">
            <option value="USC">USC</option>
            <option value="USD">USD</option>
            <option value="UNKNOWN">UNKNOWN</option>
          </select>
          <input value={centConversionFactor} onChange={(e) => setCentConversionFactor(e.target.value)} placeholder="Cent Factor (e.g. 100)" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs" />
          <input value={contractSizeOz} onChange={(e) => setContractSizeOz(e.target.value)} placeholder="Contract Oz" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs" />
          <input value={tickSize} onChange={(e) => setTickSize(e.target.value)} placeholder="Tick Size" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs" />
          <input value={tickValueAccount} onChange={(e) => setTickValueAccount(e.target.value)} placeholder="Tick Value" className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs" />
          <label className="flex items-center gap-2 text-xs text-[#F5F5F5]">
            <input type="checkbox" checked={isVerified} onChange={(e) => setIsVerified(e.target.checked)} /> Verified Source
          </label>
        </div>
        <button type="button" onClick={handleSave} className="mt-3 rounded-lg bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#08090D]">
          Register & Validate Specification
        </button>
        {msg && <div className="mt-2 font-mono-num text-xs text-[#F4D675]">{msg}</div>}
      </div>

      <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <table className="w-full text-left font-mono-num text-xs" dir="ltr">
          <thead>
            <tr className="border-b border-[#292E38] text-[#9298A5]">
              <th className="py-2">Spec ID</th>
              <th>Broker</th>
              <th>Type / Currency</th>
              <th>Contract / Tick</th>
              <th>Cent Factor</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {specs.map((s) => (
              <tr key={s.specId} className="border-b border-[#292E38]/50">
                <td className="py-2 text-[#F4D675]">{s.specId}</td>
                <td>{s.brokerName}</td>
                <td>{s.accountType} / {s.accountCurrency}</td>
                <td>{s.contractSizeOz ?? 'NULL'} oz / {s.tickSize ?? 'NULL'}</td>
                <td>{s.centConversionFactor ?? 'UNVERIFIED'}</td>
                <td className={s.isVerified ? 'text-[#22C55E]' : 'text-[#E34D59]'}>{s.validationStatus}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export const DataCleaningLogView: React.FC<{ dataset: any }> = ({ dataset }) => {
  if (!dataset) {
    return <EngineEnvelopeCard envelope={null} />;
  }
  const rep = dataset.validationReport;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <KpiTile label="Input Rows" value={String(rep.totalInputRows)} />
        <KpiTile label="Accepted Rows" value={String(rep.acceptedRows)} tone="green" />
        <KpiTile label="Duplicate IDs" value={String(rep.duplicateTradeIds.length)} tone={rep.duplicateTradeIds.length > 0 ? 'red' : 'green'} />
        <KpiTile label="Invalid Timestamps" value={String(rep.invalidTimestampsCount)} tone={rep.invalidTimestampsCount > 0 ? 'red' : 'green'} />
        <KpiTile label="Missing Costs" value={String(rep.missingCostRowsCount)} tone={rep.missingCostRowsCount > 0 ? 'amber' : 'green'} />
      </div>
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 font-mono-num text-xs" dir="ltr">
        <div className="font-bold text-[#F4D675]">SHA-256 Integrity Provenance</div>
        <div className="mt-2 text-[#9298A5]">Raw File SHA-256: {rep.fileSha256}</div>
        <div className="mt-1 text-[#9298A5]">Normalized SHA-256: {rep.normalizedSha256}</div>
        <div className="mt-3 text-[#F5F5F5]">
          Issues Recorded: {rep.issues.length} {rep.issues.length === 0 ? '(Clean import — zero anomalies)' : ''}
        </div>
        {rep.issues.map((iss: any, idx: number) => (
          <div key={idx} className="mt-1 text-[#F59E0B]">
            [{iss.severity}] Row {iss.rowIndex} ({iss.code}): {iss.message}
          </div>
        ))}
      </div>
    </div>
  );
};
