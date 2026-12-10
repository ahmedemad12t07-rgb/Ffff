import React, { useState } from 'react';
import type {
  Emp006AnalysisPayload,
  Emp006BacktestResult,
  Emp006ModelVersionRecord,
  Emp006MtfAlignmentReport,
  Emp006OverviewPayload,
  Emp006ReplayFrame,
  Emp006ReportRecord,
  Emp006ScreenId,
  Emp006TestSuiteSummary,
  Emp006ValidationRun,
} from './Emp006Types';
import { Emp006LiquidityChart } from './Emp006LiquidityChart';

interface SecondaryProps {
  screen: Emp006ScreenId;
  overview: Emp006OverviewPayload | null;
  analysis: Emp006AnalysisPayload | null;
  validationRun: Emp006ValidationRun | null;
  backtestResult: Emp006BacktestResult | null;
  mtfReport: Emp006MtfAlignmentReport | null;
  replayFrame: Emp006ReplayFrame | null;
  reports: Emp006ReportRecord[];
  testSummary: Emp006TestSuiteSummary | null;
  auditState: { chain: { valid: boolean; totalRecords: number }; logs: Array<Record<string, unknown>>; failures: Array<Record<string, unknown>> } | null;
  onRunValidation: () => void;
  onRunBacktest: () => void;
  onRunMtfAlign: () => void;
  onRunReplay: (cursor: number, mode: 'ONLINE' | 'RETROSPECTIVE') => void;
  onGenerateReport: () => void;
  onDownloadReportCsv: (reportId: string) => void;
  onDownloadReportPdf: (reportId: string) => void;
  onExplainReport: (reportId: string) => void;
  geminiNarrative: string | null;
  onDispatchContract: (target: string) => void;
  contractPacketPreview: string | null;
  onProposeVersion: (versionId: string, changeReason: string, alphaAtr: number) => void;
  onReviewVersion: (versionId: string, decision: 'APPROVED' | 'REJECTED') => void;
  onRunTests58: () => void;
}

export const Emp006ViewsSecondary: React.FC<SecondaryProps> = ({
  screen,
  overview,
  analysis,
  validationRun,
  backtestResult,
  mtfReport,
  replayFrame,
  reports,
  testSummary,
  auditState,
  onRunValidation,
  onRunBacktest,
  onRunMtfAlign,
  onRunReplay,
  onGenerateReport,
  onDownloadReportCsv,
  onDownloadReportPdf,
  onExplainReport,
  geminiNarrative,
  onDispatchContract,
  contractPacketPreview,
  onProposeVersion,
  onReviewVersion,
  onRunTests58,
}) => {
  const [replayCursor, setReplayCursor] = useState(55);
  const [replayMode, setReplayMode] = useState<'ONLINE' | 'RETROSPECTIVE'>('ONLINE');
  const [newVerId, setNewVerId] = useState('EMP6-ALG-V3.1.0');
  const [newVerReason, setNewVerReason] = useState('Tighten EQH epsilon ATR threshold for London overlap calibration');
  const [newAlphaAtr, setNewAlphaAtr] = useState(0.14);

  if (screen === 'S14_MFE_MAE') {
    const beh = analysis?.behaviors ?? [];
    return (
      <div className="space-y-3 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <h3 className="text-sm font-bold text-[#F4D675]">Signed MFE / MAE & Follow-Through Horizon ({beh.length})</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs" dir="ltr">
            <thead className="border-b border-[#292E38] text-[11px] uppercase text-[#9298A5]">
              <tr>
                <th className="py-2 pr-3">Event</th>
                <th className="py-2 pr-3">Outcome</th>
                <th className="py-2 pr-3">Return ATR</th>
                <th className="py-2 pr-3">MFE (Pts / Time)</th>
                <th className="py-2 pr-3">MAE (Pts / Time)</th>
                <th className="py-2 pr-3">Reversal Bars</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1D222D]">
              {beh.slice(0, 25).map((b) => (
                <tr key={b.eventId}>
                  <td className="py-2 pr-3 font-semibold text-[#F5F5F5]">{b.eventCategory}</td>
                  <td className={`py-2 pr-3 ${b.observationComplete ? 'text-[#20B486]' : 'text-[#F2A93B]'}`}>{b.followThroughOutcome}</td>
                  <td className="font-mono-num py-2 pr-3">{b.followThroughReturnAtr !== null ? b.followThroughReturnAtr.toFixed(2) : 'BLOCKED'}</td>
                  <td className="font-mono-num py-2 pr-3 text-[#20B486]">{b.mfePricePoints !== null ? `${b.mfePricePoints.toFixed(2)} (${b.mfeTimestampIso?.slice(11, 16)})` : '—'}</td>
                  <td className="font-mono-num py-2 pr-3 text-[#E34D59]">{b.maePricePoints !== null ? `${b.maePricePoints.toFixed(2)} (${b.maeTimestampIso?.slice(11, 16)})` : '—'}</td>
                  <td className="font-mono-num py-2 pr-3 text-[#9298A5]">{b.barsToReversal ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (screen === 'S15_HYPOTHESES') {
    const hyps = (analysis?.behaviors ?? []).flatMap((b) => b.researchHypotheses.map((h) => ({ ...h, eventId: b.eventId })));
    return (
      <div className="space-y-3 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#F4D675]">Inducement & Liquidity Magnet Hypotheses ({hyps.length})</h3>
          <span className="text-xs text-[#F2A93B]">Strict Guard: Tagged RESEARCH_HYPOTHESIS Only</span>
        </div>
        {hyps.length === 0 ? (
          <div className="text-xs text-[#9298A5]">Run analysis to extract exploratory inducement & magnet draw hypotheses.</div>
        ) : (
          <div className="space-y-2" dir="ltr">
            {hyps.slice(0, 20).map((h, i) => (
              <div key={i} className="rounded border border-[#292E38] bg-[#0B0D12] p-3 text-xs">
                <div className="font-semibold text-[#F2A93B]">{h.tag} · {h.label} · {h.eventId}</div>
                <div className="mt-1 text-[#9298A5]">{h.rationale}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (screen === 'S16_MTF_ALIGNMENT' || screen === 'S17_MTF_CONFLICTS') {
    const m = mtfReport || analysis?.mtf || null;
    return (
      <div className="space-y-4 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#F4D675]">
            {screen === 'S16_MTF_ALIGNMENT' ? 'Multi-Timeframe Dependency Graph (H4 / H1 / M15)' : 'Shared Origin Deduplication & Conflict Matrix'}
          </h3>
          <button type="button" onClick={onRunMtfAlign} className="rounded-lg bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D] whitespace-nowrap shrink-0">
            Align Available H4 / H1 / M15 Datasets
          </button>
        </div>
        {!m ? (
          <div className="text-xs text-[#9298A5]">Click Align Available H4 / H1 / M15 Datasets to inspect cross-timeframe alignment.</div>
        ) : (
          <div className="space-y-3 text-xs" dir="ltr">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {m.timeframeCompletions.map((tc) => (
                <div key={tc.timeframe} className="rounded border border-[#292E38] bg-[#0B0D12] p-3">
                  <div className="font-bold text-[#F4D675]">{tc.timeframe}</div>
                  <div className="font-mono-num mt-1 text-[#9298A5]">Bars: {tc.barCount} · Latest: {tc.latestCompletedBarIso ?? 'N/A'}</div>
                </div>
              ))}
            </div>
            <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3">
              <div className="font-semibold text-[#F5F5F5]">
                Raw Cross-TF Overlaps: {m.rawOverlapCount} · Deduplicated Unique Pools: {m.deduplicatedLiquidityCount}
              </div>
              <div className="mt-1 text-[#9298A5]">Conflicts Detected: {m.conflicts.length}</div>
              {m.conflicts.map((c) => (
                <div key={c.conflictId} className="mt-2 border-t border-[#1D222D] pt-2 text-[#F2A93B]">
                  [{c.severity}] {c.higherTf} ({c.higherBias}) vs {c.lowerTf} ({c.lowerBias}): {c.description}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  if (screen === 'S18_SPREAD_MICRO' || screen === 'S19_COMEX_ORDERBOOK') {
    const micro = analysis?.microstructure;
    if (!micro) return <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-6 text-xs text-[#9298A5]">Run analysis first.</div>;
    return (
      <div className="space-y-4 rounded-lg border border-[#292E38] bg-[#11141B] p-4" dir="ltr">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {screen === 'S18_SPREAD_MICRO' ? 'Bid/Ask Spread Analysis & Quote Synchronization' : 'COMEX vs Spot XAUUSD Isolation & Order Book Verification Guard'}
        </h3>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 text-xs">
          <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3">
            <div className="text-[#9298A5]">Mean / Max Spread</div>
            <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]">{micro.spreadStats.meanSpread ?? 'N/A'} / {micro.spreadStats.maxSpread ?? 'N/A'}</div>
          </div>
          <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3">
            <div className="text-[#9298A5]">Spread Anomalies (Z ≥ 2.5)</div>
            <div className="font-mono-num mt-1 font-bold text-[#F2A93B]">{micro.spreadStats.anomalyCount}</div>
          </div>
          <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3">
            <div className="text-[#9298A5]">Spot / COMEX Bars</div>
            <div className="font-mono-num mt-1 font-bold text-[#20B486]">{micro.comexSpotIsolation.spotBars} / {micro.comexSpotIsolation.comexBars}</div>
          </div>
          <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3">
            <div className="text-[#9298A5]">Order Book L2/L3 Status</div>
            <div className="mt-1 font-bold text-[#E34D59]">{micro.orderBookVerification.status}</div>
          </div>
        </div>
        <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3 text-xs text-[#9298A5] space-y-1">
          <div>Tick Volume Disclaimer: {micro.tickVolumeMetrics.disclaimer}</div>
          <div>Order Book Guard: {micro.orderBookVerification.rule}</div>
        </div>
      </div>
    );
  }

  if (screen === 'S20_BASELINES' || screen === 'S21_CALIBRATION_CI' || screen === 'S22_SPLITS_DRIFT') {
    return (
      <div className="space-y-4 rounded-lg border border-[#292E38] bg-[#11141B] p-4" dir="ltr">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#F4D675]">Quantitative Statistical Validation Engine (UNIT 06)</h3>
          <button type="button" onClick={onRunValidation} className="rounded-lg bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D] whitespace-nowrap shrink-0">
            Run Full Statistical Validation
          </button>
        </div>
        {!validationRun ? (
          <div className="text-xs text-[#9298A5]">Click Run Full Statistical Validation to execute 4 baselines, calibration, bootstrap CIs, splits, PSI drift & lookahead audit.</div>
        ) : (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
              <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3">
                <div className="text-[#9298A5]">Precision / FPR</div>
                <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]">{validationRun.detectionMetrics.precision} / {validationRun.detectionMetrics.falsePositiveRate}</div>
              </div>
              <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3">
                <div className="text-[#9298A5]">Recall</div>
                <div className="font-mono-num mt-1 font-bold text-[#F2A93B]">{validationRun.detectionMetrics.recall ?? 'NULL (Unlabeled)'}</div>
              </div>
              <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3">
                <div className="text-[#9298A5]">Brier / ECE</div>
                <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]">{validationRun.calibration.brierScore ?? 'N/A'} / {validationRun.calibration.expectedCalibrationError ?? 'N/A'}</div>
              </div>
              <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3">
                <div className="text-[#9298A5]">Depth PSI Drift</div>
                <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]">{validationRun.driftMonitoring.psiDepthScore} ({validationRun.driftMonitoring.driftDetected ? 'DRIFT' : 'STABLE'})</div>
              </div>
              <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3">
                <div className="text-[#9298A5]">Zero Lookahead</div>
                <div className={`mt-1 font-bold ${validationRun.lookaheadAudit.zeroLookaheadViolations ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>
                  {validationRun.lookaheadAudit.zeroLookaheadViolations ? 'VERIFIED (0 Violations)' : 'VIOLATION'}
                </div>
              </div>
            </div>

            {screen === 'S20_BASELINES' && (
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#292E38] text-[11px] uppercase text-[#9298A5]">
                  <tr>
                    <th className="py-2 pr-3">Baseline</th>
                    <th className="py-2 pr-3">N</th>
                    <th className="py-2 pr-3">Hit Rate</th>
                    <th className="py-2 pr-3">Mean ATR</th>
                    <th className="py-2 pr-3">Model Delta</th>
                    <th className="py-2 pr-3">Raw p-value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1D222D]">
                  {validationRun.baselines.map((b) => (
                    <tr key={b.baselineId}>
                      <td className="py-2 pr-3 font-semibold text-[#F5F5F5]">{b.name}</td>
                      <td className="font-mono-num py-2 pr-3">{b.sampleCount}</td>
                      <td className="font-mono-num py-2 pr-3">{b.hitRate}</td>
                      <td className="font-mono-num py-2 pr-3">{b.meanReversalAtr}</td>
                      <td className="font-mono-num py-2 pr-3 text-[#20B486]">{b.deltaVsModelAtr}</td>
                      <td className="font-mono-num py-2 pr-3">{b.pValueVsModel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {screen === 'S21_CALIBRATION_CI' && (
              <div className="space-y-2 rounded border border-[#292E38] bg-[#0B0D12] p-3">
                <div className="text-[#F2A93B]">{validationRun.calibration.heuristicGuardNotice}</div>
                <div className="font-mono-num text-[#F5F5F5]">
                  95% Block Bootstrap ({validationRun.confidenceIntervals.blockBootstrapIterations} iters, block={validationRun.confidenceIntervals.blockSizeBars}): HitRate CI [{validationRun.confidenceIntervals.reversalHitRateCi.join(', ')}] · MeanATR CI [{validationRun.confidenceIntervals.meanReversalAtrCi.join(', ')}]
                </div>
                <div className="text-[#9298A5]">
                  Bonferroni alpha={validationRun.multipleTesting.bonferroniAlpha} · Benjamini-Hochberg rejected={validationRun.multipleTesting.benjaminiHochbergRejectedCount}/{validationRun.multipleTesting.hypothesesTested}
                </div>
              </div>
            )}

            {screen === 'S22_SPLITS_DRIFT' && (
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#292E38] text-[11px] uppercase text-[#9298A5]">
                  <tr>
                    <th className="py-2 pr-3">Split</th>
                    <th className="py-2 pr-3">Bars</th>
                    <th className="py-2 pr-3">Events</th>
                    <th className="py-2 pr-3">Precision</th>
                    <th className="py-2 pr-3">FPR</th>
                    <th className="py-2 pr-3">Mean ATR</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1D222D]">
                  {validationRun.splits.map((sp) => (
                    <tr key={sp.splitName}>
                      <td className="py-2 pr-3 font-semibold text-[#F4D675]">{sp.splitName}</td>
                      <td className="font-mono-num py-2 pr-3">{sp.barStartIndex}..{sp.barEndIndex}</td>
                      <td className="font-mono-num py-2 pr-3">{sp.eventCount}</td>
                      <td className="font-mono-num py-2 pr-3">{sp.precision}</td>
                      <td className="font-mono-num py-2 pr-3">{sp.falsePositiveRate}</td>
                      <td className="font-mono-num py-2 pr-3">{sp.meanReversalAtr}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    );
  }

  if (screen === 'S23_REPLAY_DEBUGGER') {
    const maxIdx = Math.max(10, (analysis?.candles.length ?? 60) - 1);
    return (
      <div className="space-y-4 rounded-lg border border-[#292E38] bg-[#11141B] p-4" dir="ltr">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#F4D675]">Historical Replay: ONLINE (Causal) vs RETROSPECTIVE</h3>
          <div className="flex items-center gap-2 text-xs">
            <select value={replayMode} onChange={(e) => setReplayMode(e.target.value as 'ONLINE' | 'RETROSPECTIVE')} className="rounded border border-[#292E38] bg-[#0B0D12] px-2 py-1">
              <option value="ONLINE">ONLINE (Causal Strict)</option>
              <option value="RETROSPECTIVE">RETROSPECTIVE (Post-Hoc Audit)</option>
            </select>
            <input type="range" min={15} max={maxIdx} value={Math.min(replayCursor, maxIdx)} onChange={(e) => setReplayCursor(Number(e.target.value))} />
            <span className="font-mono-num text-[#9298A5]">Bar {Math.min(replayCursor, maxIdx)}</span>
            <button type="button" onClick={() => onRunReplay(Math.min(replayCursor, maxIdx), replayMode)} className="rounded bg-[#D4AF37] px-3 py-1 font-bold text-[#08090D] whitespace-nowrap shrink-0">
              Step Replay
            </button>
          </div>
        </div>
        {analysis && replayFrame && (
          <>
            <div className="font-mono-num text-xs text-[#9298A5]">
              Mode={replayFrame.mode} · Visible Levels={replayFrame.visibleLevels.length} (Hidden Future={replayFrame.hiddenFutureLevelsCount}) · Visible Events={replayFrame.visibleEvents.length} (Hidden Future={replayFrame.hiddenFutureEventsCount}) · Cursor={replayFrame.cursorTimeIso}
            </div>
            <Emp006LiquidityChart candles={analysis.candles} levels={replayFrame.visibleLevels} events={replayFrame.visibleEvents} cursorBarIndex={replayFrame.cursorBarIndex} />
          </>
        )}
      </div>
    );
  }

  if (screen === 'S24_RESEARCH_BACKTEST') {
    return (
      <div className="space-y-4 rounded-lg border border-[#292E38] bg-[#11141B] p-4" dir="ltr">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#F4D675]">Deterministic Research Backtest (No Real Trading)</h3>
          <button type="button" onClick={onRunBacktest} className="rounded-lg bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D] whitespace-nowrap shrink-0">
            Run Research Simulation
          </button>
        </div>
        {backtestResult ? (
          <div className="space-y-3 text-xs">
            <div className="rounded border border-[#F2A93B]/40 bg-[#0B0D12] p-2.5 text-[#F2A93B]">{backtestResult.liveTradingProhibitedNotice}</div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
              <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3"><div className="text-[#9298A5]">Simulated Setups</div><div className="font-mono-num mt-1 font-bold">{backtestResult.totalSimulatedSetups}</div></div>
              <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3"><div className="text-[#9298A5]">Sweep Reclaim Win</div><div className="font-mono-num mt-1 font-bold text-[#20B486]">{(backtestResult.sweepReversalWinRate * 100).toFixed(1)}%</div></div>
              <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3"><div className="text-[#9298A5]">Breakout Win</div><div className="font-mono-num mt-1 font-bold text-[#F4D675]">{(backtestResult.breakoutContinuationWinRate * 100).toFixed(1)}%</div></div>
              <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3"><div className="text-[#9298A5]">Expectancy (ATR)</div><div className="font-mono-num mt-1 font-bold">{backtestResult.expectancyAtr}</div></div>
              <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3"><div className="text-[#9298A5]">Max DD (ATR)</div><div className="font-mono-num mt-1 font-bold text-[#E34D59]">{backtestResult.maxSimulatedDrawdownAtr}</div></div>
            </div>
          </div>
        ) : (
          <div className="text-xs text-[#9298A5]">Click Run Research Simulation to compute simulated liquidity sweep/breakout setups.</div>
        )}
      </div>
    );
  }

  if (screen === 'S25_REPORTS_CONTRACTS') {
    const targets = ['EMP-001', 'EMP-002', 'EMP-003', 'EMP-004', 'EMP-005', 'EMP-010', 'MGR-002', 'MGR-003', 'MGR-004', 'EMP-014', 'EMP-015'];
    return (
      <div className="space-y-4" dir="ltr">
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#F4D675]">15-Section Institutional Reports (CSV & Binary PDF 1.4)</h3>
            <button type="button" onClick={onGenerateReport} className="rounded-lg bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D] whitespace-nowrap shrink-0">
              Generate 15-Section Report
            </button>
          </div>
          {reports.slice(0, 3).map((r) => (
            <div key={r.reportId} className="rounded border border-[#292E38] bg-[#0B0D12] p-3 text-xs space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono-num font-bold text-[#F5F5F5]">{r.reportId} · {r.timeframe} · {r.modelVersion}</span>
                <div className="flex gap-2">
                  <button type="button" onClick={() => onDownloadReportCsv(r.reportId)} className="rounded border border-[#292E38] px-2.5 py-1 hover:border-[#D4AF37]">Export CSV</button>
                  <button type="button" onClick={() => onDownloadReportPdf(r.reportId)} className="rounded border border-[#D4AF37] px-2.5 py-1 text-[#F4D675]">Export PDF 1.4</button>
                  <button type="button" onClick={() => onExplainReport(r.reportId)} className="rounded border border-[#292E38] px-2.5 py-1 text-[#9298A5]">AI Summary</button>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-1 md:grid-cols-3 text-[11px] text-[#9298A5]">
                {r.sections.map((s) => (
                  <div key={s.sectionNumber} className="truncate">{s.title} [{s.status}]</div>
                ))}
              </div>
            </div>
          ))}
          {geminiNarrative && <div className="rounded border border-[#292E38] bg-[#0B0D12] p-3 text-xs text-[#9298A5]">{geminiNarrative}</div>}
        </div>

        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 space-y-3">
          <h3 className="text-sm font-bold text-[#F4D675]">Institutional Integration Handoff Contracts (11 Peers)</h3>
          <div className="flex flex-wrap gap-2">
            {targets.map((t) => (
              <button key={t} type="button" onClick={() => onDispatchContract(t)} className="rounded border border-[#292E38] bg-[#0B0D12] px-2.5 py-1 text-xs font-semibold hover:border-[#D4AF37] whitespace-nowrap shrink-0">
                Dispatch {t}
              </button>
            ))}
          </div>
          {contractPacketPreview && (
            <pre className="max-h-48 overflow-auto rounded border border-[#292E38] bg-[#0B0D12] p-3 font-mono-num text-[11px] text-[#20B486]">
              {contractPacketPreview}
            </pre>
          )}
        </div>
      </div>
    );
  }

  // S26_GOVERNANCE_TESTS
  return (
    <div className="space-y-4" dir="ltr">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#F4D675]">58-Test Automated Verification Suite (T01..T58)</h3>
          <button type="button" onClick={onRunTests58} className="rounded-lg bg-[#D4AF37] px-4 py-1.5 text-xs font-bold text-[#08090D] whitespace-nowrap shrink-0">
            Execute All 58 Tests
          </button>
        </div>
        {testSummary && (
          <div className="space-y-2 text-xs">
            <div className="font-mono-num font-bold text-[#20B486]">
              {testSummary.passed}/{testSummary.total} PASSED · Failed={testSummary.failed} · Blocked={testSummary.blocked} · {testSummary.testVersion}
            </div>
            <div className="max-h-72 overflow-y-auto border border-[#292E38] rounded bg-[#0B0D12]">
              <table className="w-full text-left text-[11px]">
                <thead className="border-b border-[#292E38] text-[#9298A5]">
                  <tr>
                    <th className="p-2">ID</th>
                    <th className="p-2">Category</th>
                    <th className="p-2">Objective</th>
                    <th className="p-2">Actual</th>
                    <th className="p-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1D222D]">
                  {testSummary.results.map((tr) => (
                    <tr key={tr.testId}>
                      <td className="p-2 font-mono-num font-bold text-[#F4D675]">{tr.testId}</td>
                      <td className="p-2 text-[#9298A5]">{tr.category}</td>
                      <td className="p-2 text-[#F5F5F5]">{tr.objective}</td>
                      <td className="p-2 text-[#9298A5]">{tr.actualResult}</td>
                      <td className={`p-2 font-bold ${tr.status === 'PASS' ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>{tr.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 space-y-3">
        <h3 className="text-sm font-bold text-[#F4D675]">Model Version Lineage & Auditor Separation of Duties</h3>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-4 text-xs">
          <input value={newVerId} onChange={(e) => setNewVerId(e.target.value)} className="rounded border border-[#292E38] bg-[#0B0D12] px-2.5 py-1.5" placeholder="Version ID" />
          <input value={newVerReason} onChange={(e) => setNewVerReason(e.target.value)} className="md:col-span-2 rounded border border-[#292E38] bg-[#0B0D12] px-2.5 py-1.5" placeholder="Change reason" />
          <div className="flex gap-2">
            <input type="number" step="0.01" value={newAlphaAtr} onChange={(e) => setNewAlphaAtr(Number(e.target.value))} className="w-20 rounded border border-[#292E38] bg-[#0B0D12] px-2 py-1.5" />
            <button type="button" onClick={() => onProposeVersion(newVerId, newVerReason, newAlphaAtr)} className="rounded bg-[#151922] border border-[#D4AF37] px-3 py-1.5 font-semibold text-[#F4D675] whitespace-nowrap shrink-0">
              Propose
            </button>
          </div>
        </div>
        <div className="space-y-2 text-xs">
          {(overview?.versions ?? []).map((v: Emp006ModelVersionRecord) => (
            <div key={v.versionId} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#292E38] bg-[#0B0D12] p-2.5">
              <div>
                <span className="font-mono-num font-bold text-[#F4D675]">{v.versionId}</span>
                <span className="ml-2 text-[#9298A5]">{v.approvalStatus} · {v.changeReason}</span>
              </div>
              {v.approvalStatus === 'PENDING_AUDIT' && (
                <div className="flex gap-2">
                  <button type="button" onClick={() => onReviewVersion(v.versionId, 'APPROVED')} className="rounded border border-[#20B486] px-2 py-0.5 text-[#20B486]">Approve</button>
                  <button type="button" onClick={() => onReviewVersion(v.versionId, 'REJECTED')} className="rounded border border-[#E34D59] px-2 py-0.5 text-[#E34D59]">Reject</button>
                </div>
              )}
            </div>
          ))}
        </div>
        {auditState && (
          <div className="font-mono-num text-[11px] text-[#9298A5]">
            Audit Chain Intact={String(auditState.chain.valid)} · Total Logs={auditState.chain.totalRecords} · Failure Incidents={auditState.failures.length}
          </div>
        )}
      </div>
    </div>
  );
};
