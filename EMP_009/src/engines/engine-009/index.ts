/**
 * ENGINE-009 – Central Bank Gold Demand Intelligence
 * Strictly separates:
 *   1. Officially reported gold holdings (IMF IL / U.S. Treasury monthly stock data)
 *   2. Reported net holdings changes (IMF consecutive-month MoM delta across reporting countries)
 *   3. Estimated central-bank demand (isEstimate = true; explicitly MISSING when absent)
 *   4. Quarterly WGC / Metals Focus estimates (SRC-WGC, OPTIONAL; never filled from IMF data)
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import type { PitSnapshotRow } from '../../point-in-time/pitEngine.ts';
import { buildEngineResult, getLatestPit, type EngineContext } from '../engineHelpers.ts';

function isOfficialLiveOrDemo(row: PitSnapshotRow | null | undefined): row is PitSnapshotRow {
  return Boolean(row && !row.isEstimate);
}

export function runEngine009(ctx: EngineContext): EngineExecutionResult {
  const latestMap = ctx.pit.latestByIndicator;

  // 1. Officially reported gold holdings (IMF IL country series + U.S. Treasury official stock report)
  const imfHoldingsRows = Object.entries(latestMap)
    .filter(([id, row]) => id.startsWith('IMF_GOLD_HOLDINGS_') && isOfficialLiveOrDemo(row))
    .map(([, row]) => row)
    .sort((a, b) => a.indicatorId.localeCompare(b.indicatorId));
  const ustHoldings = getLatestPit(ctx, 'UST_GOLD_HOLDINGS_TONNES');
  const imfUsaHoldings = getLatestPit(ctx, 'IMF_GOLD_HOLDINGS_USA');

  const imfTotalTrackedTonnes =
    imfHoldingsRows.length > 0
      ? Math.round(imfHoldingsRows.reduce((sum, r) => sum + r.effectiveValueAtAsOf, 0) * 100) / 100
      : null;

  const usaReconciliationDiffTonnes =
    imfUsaHoldings &&
    ustHoldings &&
    imfUsaHoldings.isDemo === ustHoldings.isDemo
      ? Math.round((imfUsaHoldings.effectiveValueAtAsOf - ustHoldings.effectiveValueAtAsOf) * 10000) / 10000
      : null;

  // 2. Reported net purchases/sales proxy strictly from consecutive-month official holdings changes
  const imfNetChange = getLatestPit(ctx, 'IMF_GOLD_NET_CHANGE_PANEL_TONNES');

  // 3. Estimated central-bank demand (strictly rows tagged isEstimate = true)
  const cbDemand = getLatestPit(ctx, 'CB_GOLD_NET_TONS');
  const estimatedDemandRow = Object.values(latestMap).find(
    (r) => (r.indicatorId === 'CB_GOLD_NET_TONS' || r.indicatorId.includes('CB_GOLD_DEMAND_EST')) && r.isEstimate
  ) ?? null;

  // 4. Quarterly WGC / Metals Focus series (SRC-WGC, OPTIONAL)
  const wgcQuarterlyRow = cbDemand && cbDemand.sourceId === 'SRC-WGC' ? cbDemand : null;
  const confirmedTons = cbDemand && !cbDemand.isEstimate ? cbDemand.effectiveValueAtAsOf : null;
  const estimatedTons = estimatedDemandRow ? estimatedDemandRow.effectiveValueAtAsOf : null;

  const usedRows: Array<PitSnapshotRow | null> = [
    ...imfHoldingsRows,
    ustHoldings,
    imfNetChange,
    cbDemand,
  ];

  const findings: EngineExecutionResult['findings'] = [];

  if (imfHoldingsRows.length > 0 || ustHoldings) {
    const usaLine =
      imfUsaHoldings && ustHoldings
        ? ` | USA IMF=${imfUsaHoldings.effectiveValueAtAsOf.toFixed(2)}t vs UST=${ustHoldings.effectiveValueAtAsOf.toFixed(2)}t (diff=${usaReconciliationDiffTonnes?.toFixed(4)}t)`
        : '';
    findings.push({
      classification: imfHoldingsRows.some((r) => r.isDemo) || ustHoldings?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
      label: 'Officially Reported Gold Holdings (Monthly Stock — IMF IL & U.S. Treasury)',
      value: imfTotalTrackedTonnes !== null
        ? `${imfTotalTrackedTonnes.toFixed(2)}t across ${imfHoldingsRows.length} IMF series`
        : `${ustHoldings?.effectiveValueAtAsOf.toFixed(2)}t (U.S. Treasury)`,
      detail: `OFFICIAL_GOLD_HOLDINGS (not demand flows)${usaLine}`,
    });
  } else {
    findings.push({
      classification: 'UNCONFIRMED_INFORMATION',
      label: 'Officially Reported Gold Holdings (Monthly Stock — IMF IL & U.S. Treasury)',
      value: 'MISSING',
      detail: 'No official IMF IL or U.S. Treasury gold holdings observations available at asOfIso.',
    });
  }

  findings.push({
    classification: imfNetChange?.isDemo ? 'UNCONFIRMED_INFORMATION' : imfNetChange ? 'FACT' : 'UNCONFIRMED_INFORMATION',
    label: 'Reported Net Holdings Change (Consecutive-Month IMF IL Panel Delta)',
    value: imfNetChange ? `${imfNetChange.effectiveValueAtAsOf >= 0 ? '+' : ''}${imfNetChange.effectiveValueAtAsOf.toFixed(2)} tonnes` : 'MISSING',
    detail: imfNetChange
      ? `REPORTED_HOLDINGS_DELTA_NOT_ESTIMATED_DEMAND | Period=${imfNetChange.observationPeriod}, Frequency=${imfNetChange.dataFrequency}, Source=${imfNetChange.sourceId}`
      : 'No consecutive-month IMF IL reported holdings delta available.',
  });

  findings.push({
    classification: 'UNCONFIRMED_INFORMATION',
    label: 'Estimated Central-Bank Demand (Including Unreported/OTC Estimates)',
    value: estimatedTons !== null ? `${estimatedTons.toFixed(1)} tonnes (ESTIMATED)` : 'MISSING',
    detail: estimatedDemandRow
      ? `Period=${estimatedDemandRow.observationPeriod}, Source=${estimatedDemandRow.sourceId}, IsEstimate=true, IsDemo=${estimatedDemandRow.isDemo}`
      : 'Explicitly MISSING — no estimated central-bank demand series ingested; official holdings are NOT substituted.',
  });

  findings.push({
    classification: wgcQuarterlyRow?.isDemo ? 'UNCONFIRMED_INFORMATION' : wgcQuarterlyRow ? 'FACT' : 'UNCONFIRMED_INFORMATION',
    label: 'Quarterly WGC / Metals Focus Estimate (SRC-WGC · OPTIONAL)',
    value: wgcQuarterlyRow
      ? `${wgcQuarterlyRow.effectiveValueAtAsOf.toFixed(1)} tonnes${wgcQuarterlyRow.isDemo ? ' [DEMO]' : ''}`
      : 'OPTIONAL_MISSING',
    detail: wgcQuarterlyRow
      ? `Period=${wgcQuarterlyRow.observationPeriod}, Frequency=${wgcQuarterlyRow.dataFrequency}, IsEstimate=${wgcQuarterlyRow.isEstimate}, IsDemo=${wgcQuarterlyRow.isDemo}`
      : 'SRC-WGC is OPTIONAL (WGC_DATA_TOKEN not required). Missing quarterly WGC estimate is explicitly preserved as OPTIONAL_MISSING.',
  });

  const nonDemoWgcConfirmed = wgcQuarterlyRow && !wgcQuarterlyRow.isDemo && !wgcQuarterlyRow.isEstimate
    ? wgcQuarterlyRow.effectiveValueAtAsOf
    : null;

  return buildEngineResult({
    engineId: 'ENGINE-009',
    engineName: 'Central Bank Gold Demand Intelligence',
    domain: 'SOVEREIGN_RESERVES_GOLD',
    asOfIso: ctx.asOfIso,
    usedRows,
    findings,
    metrics: {
      confirmedNetPurchasesTonnes: confirmedTons,
      estimatedNetPurchasesTonnes: estimatedTons,
      reportingFrequency: cbDemand?.dataFrequency ?? imfNetChange?.dataFrequency ?? 'MONTHLY',
      structuralSupportSignal:
        nonDemoWgcConfirmed !== null && nonDemoWgcConfirmed > 150
          ? 'STRONG_STRUCTURAL_BID'
          : 'NEUTRAL',
      imfPanelHoldingsCount: imfHoldingsRows.length,
      imfTotalTrackedTonnes,
      imfUsaGoldHoldingsTonnes: imfUsaHoldings?.effectiveValueAtAsOf ?? null,
      ustGoldHoldingsTonnes: ustHoldings?.effectiveValueAtAsOf ?? null,
      usaReconciliationDiffTonnes,
      imfReportedNetChangePanelTonnes: imfNetChange?.effectiveValueAtAsOf ?? null,
      imfReportedNetChangePeriod: imfNetChange?.observationPeriod ?? 'MISSING',
      estimatedDemandStatus: estimatedTons !== null ? (estimatedDemandRow?.isDemo ? 'DEMO' : 'ESTIMATED') : 'MISSING',
      wgcQuarterlyEstimateTonnes: wgcQuarterlyRow?.effectiveValueAtAsOf ?? null,
      wgcSourceStatus: wgcQuarterlyRow ? (wgcQuarterlyRow.isDemo ? 'DEMO_ONLY' : 'AVAILABLE') : 'OPTIONAL_MISSING',
      demandEquivalenceNote: 'IMF_HOLDINGS_AND_DELTA_NOT_EQUIVALENT_TO_WGC_ESTIMATED_DEMAND',
    },
    limitations: [
      'SRC-WGC is OPTIONAL (WGC_DATA_TOKEN is not mandatory). Without a WGC feed, quarterly WGC/Metals Focus total demand and unreported/OTC estimates remain explicitly MISSING.',
      'IMF International Liquidity (RGV_REVS.FTO) and U.S. Treasury gold reserve reports reflect officially reported monthly reserve stocks only and are NOT equivalent to WGC estimated central-bank demand.',
      'IMF_GOLD_NET_CHANGE_PANEL_TONNES sums month-over-month changes strictly for tracked countries reporting both consecutive months t and t-1.',
    ],
    summary: `Official Holdings: ${imfHoldingsRows.length} IMF series${ustHoldings ? ' + UST' : ''}; Reported MoM Delta=${imfNetChange ? `${imfNetChange.effectiveValueAtAsOf}t (${imfNetChange.observationPeriod})` : 'MISSING'}; Estimated Demand=${estimatedTons ?? 'MISSING'}; WGC Quarterly=${wgcQuarterlyRow ? `${wgcQuarterlyRow.effectiveValueAtAsOf}t${wgcQuarterlyRow.isDemo ? ' [DEMO]' : ''}` : 'OPTIONAL_MISSING'}.`,
  });
}
