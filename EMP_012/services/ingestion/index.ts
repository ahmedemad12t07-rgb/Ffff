/**
 * EMP-012 – Data Ingestion, Normalization & XAUUSD Cent Specification Validator
 * Handles CSV/JSON parsing, schema validation, duplicate trade IDs, invalid timestamps/OHLC,
 * currency mismatches, partial fills, missing costs, and SHA-256 data versioning.
 */
import type {
  CostProvenanceTag,
  DatasetCleaningIssue,
  DatasetValidationReport,
  NormalizedCandleRecord,
  NormalizedTradeRecord,
  RawTradeInput,
  XauusdCentAccountSpec,
} from '../../types/index.ts';
import { isFiniteNumber, roundTo, sha256Hex } from '../../utils/math.ts';

export function buildXauusdCentSpec(input: {
  specId?: string;
  brokerName: string;
  accountType: 'CENT' | 'STANDARD' | 'UNKNOWN';
  accountCurrency: 'USC' | 'USD' | 'EUR' | 'UNKNOWN';
  contractSizeOz: number | null;
  tickSize: number | null;
  tickValueAccount: number | null;
  pipSize: number | null;
  pipValuePerLotAccount: number | null;
  centConversionFactor: number | null;
  verifiedSource: string;
  isVerified: boolean;
}): XauusdCentAccountSpec {
  const blockingReasons: string[] = [];

  if (!input.isVerified) {
    blockingReasons.push('SPEC_NOT_EXPLICITLY_VERIFIED');
  }
  if (input.accountType === 'UNKNOWN' || input.accountCurrency === 'UNKNOWN') {
    blockingReasons.push('ACCOUNT_TYPE_OR_CURRENCY_UNKNOWN');
  }
  if (!isFiniteNumber(input.contractSizeOz) || input.contractSizeOz <= 0) {
    blockingReasons.push('CONTRACT_SIZE_MISSING_OR_INVALID');
  }
  if (!isFiniteNumber(input.tickSize) || input.tickSize <= 0) {
    blockingReasons.push('TICK_SIZE_MISSING_OR_INVALID');
  }
  if (!isFiniteNumber(input.tickValueAccount) || input.tickValueAccount <= 0) {
    blockingReasons.push('TICK_VALUE_MISSING_OR_INVALID');
  }
  if (!isFiniteNumber(input.pipSize) || input.pipSize <= 0) {
    blockingReasons.push('PIP_SIZE_MISSING_OR_INVALID');
  }
  // Never infer cent conversion factor purely from accountType === 'CENT'
  if (input.accountType === 'CENT') {
    if (!isFiniteNumber(input.centConversionFactor) || input.centConversionFactor <= 0) {
      blockingReasons.push('CENT_CONVERSION_FACTOR_UNVERIFIED_CANNOT_INFER_FROM_LABEL');
    }
  }

  const valid = blockingReasons.length === 0;
  const specId =
    input.specId ||
    `SPEC_XAUUSD_${input.accountType}_${sha256Hex(input).slice(0, 8).toUpperCase()}`;

  const specHash = sha256Hex({
    specId,
    brokerName: input.brokerName,
    accountType: input.accountType,
    accountCurrency: input.accountCurrency,
    contractSizeOz: input.contractSizeOz,
    tickSize: input.tickSize,
    tickValueAccount: input.tickValueAccount,
    pipSize: input.pipSize,
    pipValuePerLotAccount: input.pipValuePerLotAccount,
    centConversionFactor: input.centConversionFactor,
    isVerified: input.isVerified,
  });

  return {
    specId,
    brokerName: input.brokerName,
    accountType: input.accountType,
    accountCurrency: input.accountCurrency,
    instrument: 'XAUUSD',
    contractSizeOz: input.contractSizeOz,
    tickSize: input.tickSize,
    tickValueAccount: input.tickValueAccount,
    pipSize: input.pipSize,
    pipValuePerLotAccount: input.pipValuePerLotAccount,
    centConversionFactor: input.centConversionFactor,
    verifiedSource: input.verifiedSource,
    verifiedAtIso: valid ? new Date().toISOString() : null,
    isVerified: valid,
    validationStatus: valid ? 'VERIFIED' : 'BLOCKED_UNVERIFIED',
    blockingReasons,
    specHash,
  };
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Heuristic: seconds vs milliseconds
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return n < 1e12 ? n * 1000 : n;
    }
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function toFiniteNum(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  return Number.isFinite(n) ? n : null;
}

export function parseCsvRows(csvText: string): Array<Record<string, unknown>> {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) return [];

  const splitCsvLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitCsvLine(lines[0]);
  const rows: Array<Record<string, unknown>> = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const obj: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = cols[c] ?? '';
    }
    rows.push(obj);
  }
  return rows;
}

export function validateAndNormalizeCandles(rawCandles: Array<Record<string, unknown>>): {
  candles: NormalizedCandleRecord[];
  invalidOhlcCount: number;
  duplicateCandlesCount: number;
  issues: DatasetCleaningIssue[];
} {
  const issues: DatasetCleaningIssue[] = [];
  const candles: NormalizedCandleRecord[] = [];
  const seen = new Set<string>();
  let invalidOhlcCount = 0;
  let duplicateCandlesCount = 0;

  rawCandles.forEach((row, idx) => {
    const ts = parseTimestampMs(row.ts ?? row.time ?? row.timestamp);
    const o = toFiniteNum(row.open);
    const h = toFiniteNum(row.high);
    const l = toFiniteNum(row.low);
    const c = toFiniteNum(row.close);
    const v = toFiniteNum(row.volume) ?? 0;
    const tf = String(row.timeframe || 'M15').toUpperCase();
    const sym = String(row.symbol || 'XAUUSD').toUpperCase();

    if (ts === null || o === null || h === null || l === null || c === null) {
      invalidOhlcCount++;
      issues.push({
        rowIndex: idx,
        severity: 'ERROR',
        code: 'CANDLE_NON_FINITE_OR_TS',
        message: 'Candle contains invalid timestamp or non-numeric OHLC values.',
      });
      return;
    }

    if (o <= 0 || h <= 0 || l <= 0 || c <= 0 || h < l || h < Math.max(o, c) || l > Math.min(o, c)) {
      invalidOhlcCount++;
      issues.push({
        rowIndex: idx,
        severity: 'ERROR',
        code: 'INVALID_OHLC_GEOMETRY',
        message: `OHLC bounds violated: O=${o}, H=${h}, L=${l}, C=${c}`,
      });
      return;
    }

    const key = `${sym}_${tf}_${ts}`;
    if (seen.has(key)) {
      duplicateCandlesCount++;
      issues.push({
        rowIndex: idx,
        severity: 'WARNING',
        code: 'DUPLICATE_CANDLE_TIMESTAMP',
        message: `Duplicate candle skipped at ${new Date(ts).toISOString()}`,
      });
      return;
    }
    seen.add(key);

    candles.push({
      ts,
      timeIso: new Date(ts).toISOString(),
      timeframe: tf,
      symbol: sym,
      open: o,
      high: h,
      low: l,
      close: c,
      volume: Math.max(0, v),
      spreadPoints: toFiniteNum(row.spread ?? row.spreadPoints),
    });
  });

  candles.sort((a, b) => a.ts - b.ts);
  return { candles, invalidOhlcCount, duplicateCandlesCount, issues };
}

export function previewAndValidateDataset(input: {
  rawRows: RawTradeInput[];
  rawCandles?: Array<Record<string, unknown>>;
  rawFileTextForHash: string;
  strategyId: string;
  timeframe: string;
  dataScope: 'BACKTEST' | 'DEMO';
  expectedCurrency: string;
  initialEquity: number;
}): {
  normalizedTrades: NormalizedTradeRecord[];
  normalizedCandles: NormalizedCandleRecord[];
  validationReport: DatasetValidationReport;
} {
  const issues: DatasetCleaningIssue[] = [];
  const seenTradeIds = new Set<string>();
  const duplicateTradeIds: string[] = [];
  const partialParentCounts = new Map<string, number>();
  const detectedScopes = new Set<string>();

  let invalidTimestampsCount = 0;
  let currencyMismatchesCount = 0;
  let missingCostRowsCount = 0;

  const accepted: NormalizedTradeRecord[] = [];

  input.rawRows.forEach((raw, idx) => {
    const tradeId = String(raw.tradeId ?? `ROW_${idx + 1}`).trim();
    const baseTradeId = tradeId.replace(/#partial\d+$/i, '');
    partialParentCounts.set(baseTradeId, (partialParentCounts.get(baseTradeId) ?? 0) + 1);

    const rawRowScope = raw.dataScope ? String(raw.dataScope).toUpperCase() : input.dataScope;
    detectedScopes.add(rawRowScope);

    if (seenTradeIds.has(tradeId)) {
      duplicateTradeIds.push(tradeId);
      issues.push({
        rowIndex: idx,
        tradeId,
        severity: 'ERROR',
        code: 'DUPLICATE_TRADE_ID',
        message: `Duplicate tradeId '${tradeId}' rejected.`,
      });
      return;
    }
    seenTradeIds.add(tradeId);

    const sym = String(raw.symbol ?? 'XAUUSD').toUpperCase();
    if (sym !== 'XAUUSD') {
      issues.push({
        rowIndex: idx,
        tradeId,
        severity: 'ERROR',
        code: 'UNSUPPORTED_SYMBOL',
        message: `Symbol '${sym}' rejected: EMP-012 analyzes XAUUSD only.`,
      });
      return;
    }

    const rowCurrency = String(raw.datasetCurrency ?? input.expectedCurrency).toUpperCase();
    let hasRowError = false;
    if (rowCurrency !== input.expectedCurrency.toUpperCase()) {
      currencyMismatchesCount++;
      hasRowError = true;
      issues.push({
        rowIndex: idx,
        tradeId,
        severity: 'ERROR',
        code: 'CURRENCY_MISMATCH',
        message: `Row currency '${rowCurrency}' mismatches dataset currency '${input.expectedCurrency}'.`,
      });
    }

    if (rawRowScope !== input.dataScope) {
      hasRowError = true;
      issues.push({
        rowIndex: idx,
        tradeId,
        severity: 'ERROR',
        code: 'MIXED_DATA_SCOPE',
        message: `Row scope '${rawRowScope}' conflicts with dataset scope '${input.dataScope}'. Never mix BACKTEST & DEMO.`,
      });
    }

    if (hasRowError) {
      return;
    }

    const openTs = parseTimestampMs(raw.openTime);
    const closeTs = parseTimestampMs(raw.closeTime);
    if (openTs === null || closeTs === null || closeTs < openTs) {
      invalidTimestampsCount++;
      issues.push({
        rowIndex: idx,
        tradeId,
        severity: 'ERROR',
        code: 'INVALID_TIMESTAMP_OR_ORDER',
        message: `Invalid open/close timestamps for trade '${tradeId}'.`,
      });
      return;
    }

    const signalTs = parseTimestampMs(raw.signalTime) ?? openTs;
    const featureTs = parseTimestampMs(raw.featureAvailableTime) ?? signalTs;

    const openPrice = toFiniteNum(raw.openPrice);
    const closePrice = toFiniteNum(raw.closePrice);
    const volumeLots = toFiniteNum(raw.volumeLots) ?? 0.01;

    if (openPrice === null || closePrice === null || openPrice <= 0 || closePrice <= 0 || volumeLots <= 0) {
      issues.push({
        rowIndex: idx,
        tradeId,
        severity: 'ERROR',
        code: 'INVALID_PRICE_OR_VOLUME',
        message: `Invalid entry/exit price or volume for trade '${tradeId}'.`,
      });
      return;
    }

    const grossRaw = toFiniteNum(raw.grossPnl);
    const netRaw = toFiniteNum(raw.netPnl);
    if (grossRaw === null && netRaw === null) {
      issues.push({
        rowIndex: idx,
        tradeId,
        severity: 'ERROR',
        code: 'MISSING_PNL',
        message: `Both grossPnl and netPnl missing for trade '${tradeId}'.`,
      });
      return;
    }

    const commission = toFiniteNum(raw.commission);
    const swap = toFiniteNum(raw.swap);
    const spreadCost = toFiniteNum(raw.spreadCost);
    const slippageCost = toFiniteNum(raw.slippageCost);
    const hasExplicitCostFields =
      commission !== null || swap !== null || spreadCost !== null || slippageCost !== null;

    let totalExplicitCost: number | null = null;
    if (hasExplicitCostFields) {
      totalExplicitCost =
        Math.abs(commission ?? 0) +
        Math.abs(swap ?? 0) +
        Math.abs(spreadCost ?? 0) +
        Math.abs(slippageCost ?? 0);
    } else if (grossRaw !== null && netRaw !== null) {
      totalExplicitCost = Math.abs(grossRaw - netRaw);
    }

    let costProvenance: CostProvenanceTag = 'MISSING';
    const rawTag = String(raw.costTag ?? '').toUpperCase();
    if (rawTag === 'ACTUAL' || rawTag === 'ESTIMATED' || rawTag === 'ASSUMED') {
      costProvenance = rawTag;
    } else if (hasExplicitCostFields) {
      costProvenance = 'ACTUAL';
    } else {
      missingCostRowsCount++;
      issues.push({
        rowIndex: idx,
        tradeId,
        severity: 'WARNING',
        code: 'MISSING_EXPLICIT_COSTS',
        message: `Trade '${tradeId}' lacks explicit spread/commission/swap/slippage; marked MISSING.`,
      });
    }

    const netPnl = netRaw !== null ? netRaw : grossRaw! - (totalExplicitCost ?? 0);
    const grossPnl = grossRaw !== null ? grossRaw : netPnl + (totalExplicitCost ?? 0);

    const sideUpper = String(raw.side ?? 'BUY').toUpperCase();
    const side: 'BUY' | 'SELL' = sideUpper === 'SELL' ? 'SELL' : 'BUY';

    const initRisk = toFiniteNum(raw.initialRiskAmount);
    const rMultiple = initRisk !== null && initRisk > 0 ? roundTo(netPnl / initRisk, 6) : null;

    accepted.push({
      tradeId,
      strategyId: String(raw.strategyId ?? input.strategyId),
      symbol: 'XAUUSD',
      timeframe: String(raw.timeframe ?? input.timeframe).toUpperCase(),
      side,
      openTs,
      closeTs,
      openTimeIso: new Date(openTs).toISOString(),
      closeTimeIso: new Date(closeTs).toISOString(),
      featureAvailableTs: featureTs,
      signalTs,
      openPrice,
      closePrice,
      stopLoss: toFiniteNum(raw.stopLoss),
      takeProfit: toFiniteNum(raw.takeProfit),
      volumeLots,
      grossPnl: roundTo(grossPnl, 4),
      netPnl: roundTo(netPnl, 4),
      commission,
      swap,
      spreadCost,
      slippageCost,
      totalExplicitCost: totalExplicitCost !== null ? roundTo(totalExplicitCost, 4) : null,
      costProvenance,
      initialRiskAmount: initRisk,
      rMultiple,
      returnPct: input.initialEquity > 0 ? roundTo((netPnl / input.initialEquity) * 100, 6) : null,
      equityBefore: toFiniteNum(raw.equityBefore),
      equityAfter: toFiniteNum(raw.equityAfter),
      regimeTag: raw.regimeTag ? String(raw.regimeTag) : null,
      sessionTag: raw.sessionTag ? String(raw.sessionTag) : null,
      volatilityBucket: raw.volatilityBucket ? String(raw.volatilityBucket) : null,
      dataScope: input.dataScope,
      accountCurrency: input.expectedCurrency.toUpperCase(),
      holdingMinutes: roundTo((closeTs - openTs) / 60_000, 2),
      isPartialExit: /#partial/i.test(tradeId),
    });
  });

  accepted.sort((a, b) => a.closeTs - b.closeTs);
  const candleCheck = validateAndNormalizeCandles(input.rawCandles ?? []);
  const allIssues = [...issues, ...candleCheck.issues];
  const partialFillGroupsCount = Array.from(partialParentCounts.values()).filter((c) => c > 1).length;
  const mixedScopesDetected = detectedScopes.size > 1 || (detectedScopes.size === 1 && !detectedScopes.has(input.dataScope));

  const fileSha256 = sha256Hex(input.rawFileTextForHash);
  const normalizedSha256 = sha256Hex(accepted);

  const hasBlockingErrors =
    accepted.length === 0 ||
    duplicateTradeIds.length > 0 ||
    invalidTimestampsCount > 0 ||
    currencyMismatchesCount > 0 ||
    mixedScopesDetected ||
    candleCheck.invalidOhlcCount > 0;

  return {
    normalizedTrades: accepted,
    normalizedCandles: candleCheck.candles,
    validationReport: {
      validForImport: !hasBlockingErrors,
      totalInputRows: input.rawRows.length,
      acceptedRows: accepted.length,
      rejectedRows: input.rawRows.length - accepted.length,
      duplicateTradeIds,
      invalidTimestampsCount,
      invalidOhlcCount: candleCheck.invalidOhlcCount,
      currencyMismatchesCount,
      missingCostRowsCount,
      partialFillGroupsCount,
      mixedScopesDetected,
      detectedDataScopes: Array.from(detectedScopes),
      issues: allIssues.slice(0, 100),
      fileSha256,
      normalizedSha256,
    },
  };
}
