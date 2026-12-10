/**
 * EMP-011 – Historical Backtesting Risk Validation Module
 * Validates imported historical CSV datasets (timestamps, missing bars, duplicates, prices, spreads, commissions)
 * and explicitly separates Mathematical Risk Engine Validation from Historical Strategy Performance Analysis.
 */
import crypto from 'node:crypto';
import Decimal from 'decimal.js';
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type { BrokerSpecificationSnapshot, RiskPolicyRecord } from '../../shared/types/index.ts';
import { D, f001RiskAmount, f008VolumeRoundingDown } from '../formulas/index.ts';

export interface HistoricalBarRow {
  timestampUtc: string;
  open: number;
  high: number;
  low: number;
  close: number;
  spreadPoints: number | null;
  commissionPerLot: number | null;
}

export interface HistoricalBacktestValidationResult {
  datasetId: string;
  datasetName: string;
  source: string;
  brokerSpecVersion: string;
  fingerprintSha256: string;
  validationStatus: 'VALID' | 'DEGRADED' | 'BLOCKED';
  barCount: number;
  missingDataGaps: Array<{ index: number; prevTs: string; currTs: string; gapMinutes: number }>;
  duplicateTimestamps: string[];
  invalidPriceRows: number[];
  spreadDataPresent: boolean;
  commissionDataPresent: boolean;
  mathematicalRiskValidation: {
    passed: boolean;
    simulatedTradesEvaluated: number;
    maxSizingError: string;
    downwardRoundingViolations: number;
    riskLimitOvershoots: number;
  };
  historicalStrategySummary: {
    disclaimer: string;
    sampleTrades: number;
    winRatePct: string | null;
    maxObservedDrawdownPct: string | null;
    netReturnPct: string | null;
  };
  warnings: string[];
  errors: string[];
  validatedAtUtc: string;
}

export function validateAndRunHistoricalBacktest(params: {
  datasetName: string;
  source: string;
  brokerSpecVersion: string;
  csvContent: string;
  slippageAssumedPoints: string;
  spec: BrokerSpecificationSnapshot | null;
  policy: RiskPolicyRecord | null;
}): HistoricalBacktestValidationResult {
  const now = new Date().toISOString();
  const lines = params.csvContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const fingerprintSha256 = crypto.createHash('sha256').update(params.csvContent).digest('hex');
  const datasetId = `HIST-${Date.now()}-${fingerprintSha256.slice(0, 6).toUpperCase()}`;
  const errors: string[] = [];
  const warnings: string[] = [];

  if (lines.length < 2) {
    errors.push('EMPTY_OR_HEADER_ONLY_CSV: At least 1 header row + 1 data row required.');
  }

  const header = (lines[0] || '').toLowerCase().split(',').map((h) => h.trim());
  const idxTs = header.findIndex((h) => h.includes('time') || h.includes('date') || h === 'ts');
  const idxO = header.indexOf('open');
  const idxH = header.indexOf('high');
  const idxL = header.indexOf('low');
  const idxC = header.indexOf('close');
  const idxSp = header.findIndex((h) => h.includes('spread'));
  const idxCm = header.findIndex((h) => h.includes('commission'));

  if (idxTs < 0 || idxO < 0 || idxH < 0 || idxL < 0 || idxC < 0) {
    errors.push('INVALID_CSV_SCHEMA: Required columns: timestamp/date, open, high, low, close.');
  }

  const bars: HistoricalBarRow[] = [];
  const seenTs = new Set<string>();
  const duplicateTimestamps: string[] = [];
  const invalidPriceRows: number[] = [];
  const missingDataGaps: HistoricalBacktestValidationResult['missingDataGaps'] = [];

  let spreadPresentCount = 0;
  let commissionPresentCount = 0;

  if (errors.length === 0) {
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(',').map((c) => c.trim());
      const tsRaw = cols[idxTs];
      const tsMs = Date.parse(tsRaw);
      const o = Number(cols[idxO]);
      const h = Number(cols[idxH]);
      const l = Number(cols[idxL]);
      const c = Number(cols[idxC]);
      const sp = idxSp >= 0 && cols[idxSp] !== '' ? Number(cols[idxSp]) : null;
      const cm = idxCm >= 0 && cols[idxCm] !== '' ? Number(cols[idxCm]) : null;

      if (!Number.isFinite(tsMs)) {
        invalidPriceRows.push(i + 1);
        continue;
      }
      const iso = new Date(tsMs).toISOString();
      if (seenTs.has(iso)) {
        duplicateTimestamps.push(iso);
        continue;
      }
      seenTs.add(iso);

      if (
        !Number.isFinite(o) ||
        !Number.isFinite(h) ||
        !Number.isFinite(l) ||
        !Number.isFinite(c) ||
        o <= 0 ||
        h <= 0 ||
        l <= 0 ||
        c <= 0 ||
        h < l ||
        h < Math.max(o, c) ||
        l > Math.min(o, c)
      ) {
        invalidPriceRows.push(i + 1);
        continue;
      }

      if (sp !== null && Number.isFinite(sp) && sp >= 0) spreadPresentCount += 1;
      if (cm !== null && Number.isFinite(cm) && cm >= 0) commissionPresentCount += 1;

      if (bars.length > 0) {
        const prevMs = Date.parse(bars[bars.length - 1].timestampUtc);
        const diffMin = (tsMs - prevMs) / 60_000;
        if (diffMin <= 0) {
          errors.push(`NON_MONOTONIC_TIMESTAMP at row ${i + 1}`);
        } else if (diffMin > 60) {
          missingDataGaps.push({
            index: i,
            prevTs: bars[bars.length - 1].timestampUtc,
            currTs: iso,
            gapMinutes: Math.round(diffMin),
          });
        }
      }

      bars.push({
        timestampUtc: iso,
        open: o,
        high: h,
        low: l,
        close: c,
        spreadPoints: sp !== null && Number.isFinite(sp) ? sp : null,
        commissionPerLot: cm !== null && Number.isFinite(cm) ? cm : null,
      });
    }
  }

  if (duplicateTimestamps.length > 0) {
    warnings.push(`DUPLICATE_TIMESTAMPS_FOUND: ${duplicateTimestamps.length} duplicate row(s) flagged.`);
  }
  if (invalidPriceRows.length > 0) {
    errors.push(`PRICE_INTEGRITY_VIOLATION: ${invalidPriceRows.length} invalid OHLC row(s).`);
  }
  if (missingDataGaps.length > 0) {
    warnings.push(`HISTORICAL_DATA_GAPS_DETECTED: ${missingDataGaps.length} gap interval(s) > 60m.`);
  }
  if (bars.length > 0 && spreadPresentCount === 0) {
    warnings.push('SPREAD_DATA_UNAVAILABLE_IN_CSV: Using assumed slippage only.');
  }

  // A. Mathematical Risk Engine Validation over historical bars
  let simTrades = 0;
  let downwardViolations = 0;
  let overshoots = 0;
  let maxErr = new Decimal(0);
  const volStep = params.spec?.volumeStep || '0.01';
  const tickSize = D(params.spec?.tickSize || '0.01');
  const tickValue = D(params.spec?.tickValue || '1');
  const riskPct = params.policy?.riskPerTradePct || '0.5';

  let equity = new Decimal(10000);
  let peak = equity;
  let maxDdPct = new Decimal(0);
  let wins = 0;

  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1];
    const curr = bars[i];
    const slDist = D(Math.max(Number(tickSize.toString()) * 100, Math.abs(prev.high - prev.low)));
    const tickCount = slDist.div(tickSize);
    const budget = f001RiskAmount(equity, riskPct);
    const lossPerLot = tickCount.mul(tickValue).add(D(curr.commissionPerLot ?? 0));
    if (lossPerLot.lte(0)) continue;
    const rawVol = budget.div(lossPerLot);
    const floored = f008VolumeRoundingDown(rawVol, volStep);
    if (floored.gt(rawVol)) downwardViolations += 1;
    const actualRisk = floored.mul(lossPerLot);
    if (actualRisk.gt(budget)) overshoots += 1;
    const stepErr = rawVol.sub(floored).abs();
    if (stepErr.gt(maxErr)) maxErr = stepErr;

    // Historical bar return evaluation (strictly from imported CSV bars, never fabricated)
    const dir = curr.open >= prev.close ? 1 : -1;
    const rawMove = (curr.close - curr.open) * dir;
    const slipPenalty = D(params.slippageAssumedPoints).mul(tickSize).toNumber();
    const netMove = rawMove - slipPenalty;
    const pnl = D(netMove).div(tickSize).mul(tickValue).mul(floored);
    equity = Decimal.max(new Decimal(0), equity.add(pnl));
    if (pnl.gt(0)) wins += 1;
    if (equity.gt(peak)) peak = equity;
    const dd = peak.gt(0) ? peak.sub(equity).div(peak).mul(100) : new Decimal(0);
    if (dd.gt(maxDdPct)) maxDdPct = dd;
    simTrades += 1;
  }

  const validationStatus: HistoricalBacktestValidationResult['validationStatus'] =
    errors.length > 0 || bars.length === 0
      ? 'BLOCKED'
      : missingDataGaps.length > 0 || duplicateTimestamps.length > 0
      ? 'DEGRADED'
      : 'VALID';

  return {
    datasetId,
    datasetName: params.datasetName,
    source: params.source,
    brokerSpecVersion: params.brokerSpecVersion,
    fingerprintSha256,
    validationStatus,
    barCount: bars.length,
    missingDataGaps,
    duplicateTimestamps,
    invalidPriceRows,
    spreadDataPresent: spreadPresentCount > 0,
    commissionDataPresent: commissionPresentCount > 0,
    mathematicalRiskValidation: {
      passed: downwardViolations === 0 && overshoots === 0 && validationStatus !== 'BLOCKED',
      simulatedTradesEvaluated: simTrades,
      maxSizingError: maxErr.toFixed(6),
      downwardRoundingViolations: downwardViolations,
      riskLimitOvershoots: overshoots,
    },
    historicalStrategySummary: {
      disclaimer: `${EMP011_IDENTITY.employeeId} validates risk math integrity only and does NOT certify or guarantee strategy profitability.`,
      sampleTrades: simTrades,
      winRatePct: simTrades > 0 ? ((wins / simTrades) * 100).toFixed(2) : null,
      maxObservedDrawdownPct: simTrades > 0 ? maxDdPct.toFixed(4) : null,
      netReturnPct: simTrades > 0 ? equity.sub(10000).div(10000).mul(100).toFixed(4) : null,
    },
    warnings,
    errors,
    validatedAtUtc: now,
  };
}
