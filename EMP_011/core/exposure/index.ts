/**
 * ENG-016 – Exposure Intelligence
 * ENG-017 – Correlation Risk Intelligence
 */
import Decimal from 'decimal.js';
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type {
  BrokerSpecificationSnapshot,
  EngineExecutionResult,
  OpenPositionRecord,
  RiskPolicyRecord,
} from '../../shared/types/index.ts';
import { D, f009GrossExposure, f010NetExposure, f025PortfolioConcentrationPct, f026CorrelationRisk } from '../formulas/index.ts';

export interface ExposureIntelligenceResult {
  grossExposureBase: string;
  netExposureBase: string;
  longExposureBase: string;
  shortExposureBase: string;
  directionalBias: 'NET_LONG' | 'NET_SHORT' | 'FLAT';
  symbolConcentrationPct: Record<string, string>;
  maxSinglePositionConcentrationPct: string;
  exceedsGrossExposureLimit: boolean;
}

export function runEng016ExposureIntelligence(params: {
  spec: BrokerSpecificationSnapshot;
  policy: RiskPolicyRecord | null;
  openPositions: OpenPositionRecord[];
  proposedTrade?: { symbol: string; direction: 'BUY' | 'SELL'; volumeLots: string; price: string } | null;
  notionalConversionRate?: string;
}): EngineExecutionResult<ExposureIntelligenceResult> {
  const now = new Date().toISOString();
  const conv = D(params.notionalConversionRate ?? '1');
  const contractSize = D(params.spec.contractSize);

  const items: Array<{ symbol: string; signedNotional: Decimal }> = params.openPositions.map((p) => {
    const absNotional = D(p.volumeLots).mul(contractSize).mul(D(p.currentPrice)).mul(conv);
    return {
      symbol: p.symbol,
      signedNotional: p.direction === 'BUY' ? absNotional : absNotional.neg(),
    };
  });

  if (params.proposedTrade && D(params.proposedTrade.volumeLots).gt(0)) {
    const propAbs = D(params.proposedTrade.volumeLots)
      .mul(contractSize)
      .mul(D(params.proposedTrade.price))
      .mul(conv);
    items.push({
      symbol: params.proposedTrade.symbol,
      signedNotional: params.proposedTrade.direction === 'BUY' ? propAbs : propAbs.neg(),
    });
  }

  const gross = f009GrossExposure(items.map((i) => i.signedNotional));
  const net = f010NetExposure(items.map((i) => i.signedNotional));
  const longSum = items
    .filter((i) => i.signedNotional.gt(0))
    .reduce((acc, i) => acc.add(i.signedNotional), new Decimal(0));
  const shortSum = items
    .filter((i) => i.signedNotional.lt(0))
    .reduce((acc, i) => acc.add(i.signedNotional.abs()), new Decimal(0));

  const symbolTotals = new Map<string, Decimal>();
  let maxSinglePos = new Decimal(0);
  for (const i of items) {
    const absN = i.signedNotional.abs();
    maxSinglePos = Decimal.max(maxSinglePos, absN);
    symbolTotals.set(i.symbol, (symbolTotals.get(i.symbol) || new Decimal(0)).add(absN));
  }

  const symbolConcentrationPct: Record<string, string> = {};
  if (gross.gt(0)) {
    for (const [sym, val] of symbolTotals.entries()) {
      symbolConcentrationPct[sym] = f025PortfolioConcentrationPct(val, gross).toFixed(2);
    }
  }

  const maxSinglePositionConcentrationPct = gross.gt(0)
    ? f025PortfolioConcentrationPct(maxSinglePos, gross).toFixed(2)
    : '0.00';

  const errors: string[] = [];
  let exceedsGrossExposureLimit = false;
  if (params.policy && gross.gt(D(params.policy.maxGrossExposureBase))) {
    exceedsGrossExposureLimit = true;
    errors.push(
      `EXCESSIVE_GROSS_EXPOSURE: Gross exposure (${gross.toFixed(2)}) > policy max (${params.policy.maxGrossExposureBase}).`
    );
  }

  return {
    engineId: 'ENG-016',
    engineName: 'Exposure Intelligence',
    executedAtUtc: now,
    status: errors.length > 0 ? 'BLOCKED' : 'OK',
    warnings: [],
    errors,
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      grossExposureBase: gross.toFixed(4),
      netExposureBase: net.toFixed(4),
      longExposureBase: longSum.toFixed(4),
      shortExposureBase: shortSum.toFixed(4),
      directionalBias: net.gt(0) ? 'NET_LONG' : net.lt(0) ? 'NET_SHORT' : 'FLAT',
      symbolConcentrationPct,
      maxSinglePositionConcentrationPct,
      exceedsGrossExposureLimit,
    },
  };
}

export interface CorrelationRiskResult {
  historicalCorrelation: string | null;
  rollingCorrelation: string | null;
  correlationStability: 'STABLE' | 'UNSTABLE' | 'BREAKDOWN_DETECTED' | 'INSUFFICIENT_DATA';
  breakdownDetected: boolean;
  jointExposureRisk: string;
  worstCaseCorrelatedLoss: string;
  disclaimer: string;
}

function pearsonCorrelation(xs: number[], ys: number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 5) return null;
  const xSlice = xs.slice(xs.length - n);
  const ySlice = ys.slice(ys.length - n);
  const mx = xSlice.reduce((a, b) => a + b, 0) / n;
  const my = ySlice.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    const ax = xSlice[i] - mx;
    const ay = ySlice[i] - my;
    num += ax * ay;
    dx += ax * ax;
    dy += ay * ay;
  }
  const denom = Math.sqrt(dx * dy);
  if (denom <= 1e-12) return null;
  return Math.max(-1, Math.min(1, num / denom));
}

export function runEng017CorrelationRisk(params: {
  primaryRisk: string;
  secondaryRisk: string;
  seriesA?: number[];
  seriesB?: number[];
}): EngineExecutionResult<CorrelationRiskResult> {
  const now = new Date().toISOString();
  const warnings: string[] = [];
  const r1 = D(params.primaryRisk);
  const r2 = D(params.secondaryRisk);

  const histRho = params.seriesA && params.seriesB ? pearsonCorrelation(params.seriesA, params.seriesB) : null;
  const rollWindow = 10;
  const rollRho =
    params.seriesA && params.seriesB && params.seriesA.length >= rollWindow && params.seriesB.length >= rollWindow
      ? pearsonCorrelation(params.seriesA.slice(-rollWindow), params.seriesB.slice(-rollWindow))
      : histRho;

  let stability: CorrelationRiskResult['correlationStability'] = 'INSUFFICIENT_DATA';
  let breakdownDetected = false;
  if (histRho !== null && rollRho !== null) {
    const shift = Math.abs(rollRho - histRho);
    if (shift >= 0.45 || (histRho < -0.2 && rollRho > 0.2)) {
      stability = 'BREAKDOWN_DETECTED';
      breakdownDetected = true;
      warnings.push(
        `CORRELATION_BREAKDOWN_DETECTED: Historical rho=${histRho.toFixed(3)} shifted to rolling rho=${rollRho.toFixed(3)}.`
      );
    } else if (shift >= 0.25) {
      stability = 'UNSTABLE';
      warnings.push(`CORRELATION_UNSTABLE: Shift of ${shift.toFixed(3)} between historical and rolling correlation.`);
    } else {
      stability = 'STABLE';
    }
  } else {
    warnings.push('CORRELATION_SERIES_UNAVAILABLE: Using conservative rho=+1.00 worst-case aggregation.');
  }

  // Never treat negative correlation as guaranteed protection: evaluate both observed and rho=1 worst-case
  const effectiveRho = rollRho !== null ? Math.max(0, rollRho) : 1;
  const jointExposureRisk = f026CorrelationRisk(r1, r2, effectiveRho.toFixed(4));
  const worstCaseCorrelatedLoss = f026CorrelationRisk(r1, r2, '1');

  return {
    engineId: 'ENG-017',
    engineName: 'Correlation Risk Intelligence',
    executedAtUtc: now,
    status: breakdownDetected ? 'WARNING' : 'OK',
    warnings,
    errors: [],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      historicalCorrelation: histRho !== null ? histRho.toFixed(4) : null,
      rollingCorrelation: rollRho !== null ? rollRho.toFixed(4) : null,
      correlationStability: stability,
      breakdownDetected,
      jointExposureRisk: jointExposureRisk.toFixed(4),
      worstCaseCorrelatedLoss: worstCaseCorrelatedLoss.toFixed(4),
      disclaimer:
        'Correlation is non-stationary and never treated as permanent or guaranteed hedging protection.',
    },
  };
}
