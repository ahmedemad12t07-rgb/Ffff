/**
 * ENG-015 – Currency Conversion Intelligence
 * Records currency pair, rate, source, timestamp, direction, formula, and staleness rejection.
 */
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type { CurrencyRateSnapshot, EngineExecutionResult } from '../../shared/types/index.ts';
import { D, f020CurrencyConversion } from '../formulas/index.ts';

export interface CurrencyConversionResult {
  valid: boolean;
  fromCurrency: string;
  toCurrency: string;
  pair: string;
  rate: string | null;
  direction: 'DIRECT_MULTIPLY' | 'INVERSE_DIVIDE' | 'IDENTITY_1_TO_1' | null;
  source: string;
  timestampUtc: string;
  ageSeconds: number | null;
  isStale: boolean;
  appliedFormula: string;
  convertedSampleUnit: string | null;
}

export function runEng015CurrencyConversion(params: {
  fromCurrency: string;
  toCurrency: string;
  rateSnapshot: CurrencyRateSnapshot | null;
  referenceNowUtc?: string;
  amountToConvert?: string;
}): EngineExecutionResult<CurrencyConversionResult> {
  const nowIso = params.referenceNowUtc || new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const from = params.fromCurrency.toUpperCase();
  const to = params.toCurrency.toUpperCase();

  // Same currency -> exact 1:1 identity
  if (from === to) {
    const amt = params.amountToConvert ?? '1';
    const converted = f020CurrencyConversion({ amount: amt, rate: '1', direction: 'IDENTITY_1_TO_1' });
    return {
      engineId: 'ENG-015',
      engineName: 'Currency Conversion Intelligence',
      executedAtUtc: nowIso,
      status: 'OK',
      warnings: [],
      errors: [],
      formulaVersion: EMP011_IDENTITY.formulaVersion,
      data: {
        valid: true,
        fromCurrency: from,
        toCurrency: to,
        pair: `${from}${to}`,
        rate: '1',
        direction: 'IDENTITY_1_TO_1',
        source: 'SAME_CURRENCY_IDENTITY',
        timestampUtc: nowIso,
        ageSeconds: 0,
        isStale: false,
        appliedFormula: 'Amount * 1 (Same Currency)',
        convertedSampleUnit: converted.toFixed(6),
      },
    };
  }

  const snap = params.rateSnapshot;
  if (!snap) {
    return {
      engineId: 'ENG-015',
      engineName: 'Currency Conversion Intelligence',
      executedAtUtc: nowIso,
      status: 'BLOCKED',
      warnings: [],
      errors: [`MISSING_CONVERSION_RATE: Required exchange rate ${from}->${to} is missing.`],
      formulaVersion: EMP011_IDENTITY.formulaVersion,
      data: {
        valid: false,
        fromCurrency: from,
        toCurrency: to,
        pair: `${from}${to}`,
        rate: null,
        direction: null,
        source: 'NONE',
        timestampUtc: nowIso,
        ageSeconds: null,
        isStale: true,
        appliedFormula: 'NONE',
        convertedSampleUnit: null,
      },
    };
  }

  const errors: string[] = [];
  const rateMs = Date.parse(snap.timestampUtc);
  const ageSeconds = Number.isFinite(rateMs) ? Math.floor((nowMs - rateMs) / 1000) : null;
  const isStale = ageSeconds === null || ageSeconds > snap.maxAgeSeconds || ageSeconds < -60;

  if (isStale) {
    errors.push(
      `STALE_CONVERSION_RATE: Rate ${snap.pair} age (${ageSeconds ?? 'INVALID'}s) exceeds maxAgeSeconds (${snap.maxAgeSeconds}s).`
    );
  }

  const pairMatch =
    (snap.fromCurrency === from && snap.toCurrency === to) ||
    (snap.fromCurrency === to && snap.toCurrency === from);
  if (!pairMatch) {
    errors.push(`CURRENCY_PAIR_MISMATCH: Snapshot ${snap.fromCurrency}/${snap.toCurrency} does not convert ${from}->${to}.`);
  }

  let effectiveDirection = snap.direction;
  if (snap.fromCurrency === to && snap.toCurrency === from && snap.direction === 'DIRECT_MULTIPLY') {
    effectiveDirection = 'INVERSE_DIVIDE';
  }

  let convertedSampleUnit: string | null = null;
  try {
    if (D(snap.rate).lte(0)) {
      errors.push('INVALID_CONVERSION_RATE: Rate must be > 0.');
    } else {
      const converted = f020CurrencyConversion({
        amount: params.amountToConvert ?? '1',
        rate: snap.rate,
        direction: effectiveDirection,
      });
      convertedSampleUnit = converted.toFixed(6);
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : 'CURRENCY_CONVERSION_ERROR');
  }

  const valid = errors.length === 0;
  const formulaDesc =
    effectiveDirection === 'DIRECT_MULTIPLY'
      ? `Amount * ${snap.rate}`
      : effectiveDirection === 'INVERSE_DIVIDE'
      ? `Amount / ${snap.rate}`
      : 'Amount * 1';

  return {
    engineId: 'ENG-015',
    engineName: 'Currency Conversion Intelligence',
    executedAtUtc: nowIso,
    status: valid ? 'OK' : 'BLOCKED',
    warnings: [],
    errors,
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      valid,
      fromCurrency: from,
      toCurrency: to,
      pair: snap.pair,
      rate: snap.rate,
      direction: effectiveDirection,
      source: snap.source,
      timestampUtc: snap.timestampUtc,
      ageSeconds,
      isStale,
      appliedFormula: formulaDesc,
      convertedSampleUnit,
    },
  };
}
