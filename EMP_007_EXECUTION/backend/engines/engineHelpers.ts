/**
 * EMP-007 – TITAN EXECUTION SUPREME
 * Shared Engine Envelope Builder & Causal Microstructure Utilities
 */
import { canonicalJsonHash, EMP007_MODEL_VERSION } from '../db.ts';
import type {
  Emp007EngineDescriptor,
  Emp007EngineResult,
  Emp007EngineValidationIssue,
  MarketBar,
  TradeDirection,
} from '../types.ts';

export function buildEngineResult<O>(
  desc: Pick<Emp007EngineDescriptor, 'engineId' | 'engineName' | 'version'>,
  status: 'REJECTED' | 'BLOCKED',
  output: null,
  issues?: Emp007EngineValidationIssue[],
  limitations?: string[]
): Emp007EngineResult<O>;
export function buildEngineResult<O>(
  desc: Pick<Emp007EngineDescriptor, 'engineId' | 'engineName' | 'version'>,
  status: Emp007EngineResult<O>['status'],
  output: O | null,
  issues?: Emp007EngineValidationIssue[],
  limitations?: string[]
): Emp007EngineResult<O>;
export function buildEngineResult<O>(
  desc: Pick<Emp007EngineDescriptor, 'engineId' | 'engineName' | 'version'>,
  status: Emp007EngineResult<O>['status'],
  output: O | null,
  issues: Emp007EngineValidationIssue[] = [],
  limitations: string[] = []
): Emp007EngineResult<O> {
  const executedAt = new Date().toISOString();
  return {
    ok: status === 'EXECUTED',
    engineId: desc.engineId,
    engineName: desc.engineName,
    version: desc.version || EMP007_MODEL_VERSION,
    status,
    issues,
    limitations,
    output,
    deterministicHash: canonicalJsonHash({ engineId: desc.engineId, version: desc.version, status, output, issues }),
    executedAt,
  };
}

export function getDirectionSign(direction: TradeDirection): 1 | -1 {
  return direction === 'LONG' ? 1 : -1;
}

export function classifyUtcSession(ts: number): 'ASIAN' | 'LONDON' | 'OVERLAP' | 'NEW_YORK' | 'ROLLOVER' {
  const hour = new Date(ts).getUTCHours();
  if (hour >= 0 && hour < 7) return 'ASIAN';
  if (hour >= 7 && hour < 13) return 'LONDON';
  if (hour >= 13 && hour < 16) return 'OVERLAP';
  if (hour >= 16 && hour < 21) return 'NEW_YORK';
  return 'ROLLOVER';
}

export function computeCausalAtr(bars: MarketBar[], index: number, period = 14): number | null {
  if (index < period || index >= bars.length) return null;
  let sumTr = 0;
  for (let i = index - period + 1; i <= index; i++) {
    const prevClose = bars[i - 1].close;
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - prevClose),
      Math.abs(bars[i].low - prevClose)
    );
    sumTr += tr;
  }
  return Number((sumTr / period).toFixed(4));
}

export function findCausalSwings(bars: MarketBar[], endIndex: number, lookback = 24, leftRight = 2): {
  swingHigh: number;
  swingLow: number;
  swingHighIdx: number;
  swingLowIdx: number;
} {
  const start = Math.max(leftRight, endIndex - lookback);
  let swingHigh = -Infinity;
  let swingLow = Infinity;
  let swingHighIdx = start;
  let swingLowIdx = start;
  const maxPivotIdx = endIndex - leftRight; // strictly causal: right confirmation bars <= endIndex

  for (let i = start; i <= maxPivotIdx; i++) {
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= leftRight; k++) {
      if (bars[i].high <= bars[i - k].high || bars[i].high <= bars[i + k].high) isHigh = false;
      if (bars[i].low >= bars[i - k].low || bars[i].low >= bars[i + k].low) isLow = false;
    }
    if (isHigh && bars[i].high > swingHigh) {
      swingHigh = bars[i].high;
      swingHighIdx = i;
    }
    if (isLow && bars[i].low < swingLow) {
      swingLow = bars[i].low;
      swingLowIdx = i;
    }
  }

  if (!Number.isFinite(swingHigh)) {
    for (let i = Math.max(0, endIndex - lookback); i <= endIndex; i++) {
      if (bars[i].high > swingHigh) {
        swingHigh = bars[i].high;
        swingHighIdx = i;
      }
    }
  }
  if (!Number.isFinite(swingLow)) {
    for (let i = Math.max(0, endIndex - lookback); i <= endIndex; i++) {
      if (bars[i].low < swingLow) {
        swingLow = bars[i].low;
        swingLowIdx = i;
      }
    }
  }

  return {
    swingHigh: Number(swingHigh.toFixed(2)),
    swingLow: Number(swingLow.toFixed(2)),
    swingHighIdx,
    swingLowIdx,
  };
}
