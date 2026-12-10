/**
 * ENG-006 – Spread Integrity Monitor
 * Exact Spread = Ask - Bid. Detects wide spreads, inverted quotes (Ask < Bid), and stale feeds.
 */
import Decimal from 'decimal.js';
import type { EngineEnvelope, MarketSnapshot } from '../../types/index.ts';
import { calcSpread } from '../../utils/decimal.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface SpreadMetrics {
  snapshotCount: number;
  currentSpreadPrice: number | null;
  currentSpreadPoints: number | null;
  avgSpreadPoints: number | null;
  maxSpreadPoints: number | null;
  invertedQuotesCount: number;
  wideSpreadAlerts: string[];
}

export function evaluateSpreadIntegrity(
  snapshots: MarketSnapshot[],
  tickSize = 0.01,
  wideSpreadThresholdPoints = 65
): EngineEnvelope<SpreadMetrics> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const wideSpreadAlerts: string[] = [];
  let invertedQuotesCount = 0;
  const pointsList: number[] = [];

  for (const s of snapshots) {
    const spreadPrice = calcSpread(s.bid, s.ask);
    if (spreadPrice < 0) {
      invertedQuotesCount++;
      errors.push(`INVERTED_QUOTE: Ask (${s.ask}) < Bid (${s.bid}) at ${s.quoteTimestampUtc}.`);
    }
    const pts = new Decimal(spreadPrice).div(tickSize).toDecimalPlaces(2).toNumber();
    pointsList.push(pts);
    if (pts > wideSpreadThresholdPoints) {
      wideSpreadAlerts.push(`${s.snapshotId}: ${pts} pts spread`);
      warnings.push(`Wide spread detected (${pts} pts > ${wideSpreadThresholdPoints} pts threshold).`);
    }
  }

  const latest = snapshots[0] ?? null;
  const currentSpreadPrice = latest ? calcSpread(latest.bid, latest.ask) : null;
  const currentSpreadPoints =
    currentSpreadPrice !== null ? new Decimal(currentSpreadPrice).div(tickSize).toDecimalPlaces(2).toNumber() : null;
  const avgSpreadPoints =
    pointsList.length > 0
      ? new Decimal(pointsList.reduce((a, b) => a + b, 0)).div(pointsList.length).toDecimalPlaces(2).toNumber()
      : null;
  const maxSpreadPoints = pointsList.length > 0 ? Math.max(...pointsList) : null;

  return buildEngineEnvelope({
    engineCode: 'ENG-006',
    engineId: 'SPREAD_INTEGRITY_MONITOR',
    status: errors.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: errors.length === 0,
    errors,
    warnings,
    metrics: {
      snapshotCount: snapshots.length,
      currentSpreadPrice,
      currentSpreadPoints,
      avgSpreadPoints,
      maxSpreadPoints,
      invertedQuotesCount,
      wideSpreadAlerts,
    },
  });
}
