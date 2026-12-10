/**
 * EMP-013 – Decimal Arithmetic & Cryptographic Utilities
 * Strictly uses Decimal.js for every financial calculation (zero IEEE-754 float drift).
 */
import crypto from 'node:crypto';
import Decimal from 'decimal.js';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

/**
 * Mandatory Slippage Equations:
 * BUY:  FillPrice - ReferenceAsk   (positive = adverse slippage)
 * SELL: ReferenceBid - FillPrice   (positive = adverse slippage)
 */
export function calcSlippage(
  side: 'BUY' | 'SELL',
  fillPrice: number | string,
  referenceBid: number | string,
  referenceAsk: number | string
): {
  slippagePriceUnits: number;
  direction: 'ADVERSE' | 'FAVORABLE' | 'ZERO';
} {
  const fill = new Decimal(fillPrice);
  const raw =
    side === 'BUY'
      ? fill.minus(new Decimal(referenceAsk))
      : new Decimal(referenceBid).minus(fill);
  const val = raw.toDecimalPlaces(6).toNumber();
  return {
    slippagePriceUnits: val,
    direction: raw.gt(0) ? 'ADVERSE' : raw.lt(0) ? 'FAVORABLE' : 'ZERO',
  };
}

/**
 * Spread = Ask - Bid
 */
export function calcSpread(bid: number | string, ask: number | string): number {
  return new Decimal(ask).minus(new Decimal(bid)).toDecimalPlaces(6).toNumber();
}

/**
 * Average Fill Price = Sum(FillPrice * FillVolume) / Sum(FillVolume)
 */
export function calcWeightedAverageFillPrice(
  fills: ReadonlyArray<{ fillPrice: number | string; fillVolume: number | string }>
): number | null {
  if (fills.length === 0) return null;
  let num = new Decimal(0);
  let den = new Decimal(0);
  for (const f of fills) {
    const p = new Decimal(f.fillPrice);
    const v = new Decimal(f.fillVolume);
    if (v.lte(0)) continue;
    num = num.plus(p.times(v));
    den = den.plus(v);
  }
  if (den.lte(0)) return null;
  return num.div(den).toDecimalPlaces(6).toNumber();
}

/**
 * Remaining Volume = Requested Volume - Confirmed Filled Volume
 */
export function calcRemainingVolume(
  requestedVolume: number | string,
  fills: ReadonlyArray<{ fillVolume: number | string }>
): { filledVolume: number; remainingVolume: number } {
  const req = new Decimal(requestedVolume);
  let filled = new Decimal(0);
  for (const f of fills) {
    const v = new Decimal(f.fillVolume);
    if (v.gt(0)) filled = filled.plus(v);
  }
  const remaining = Decimal.max(new Decimal(0), req.minus(filled));
  return {
    filledVolume: filled.toDecimalPlaces(6).toNumber(),
    remainingVolume: remaining.toDecimalPlaces(6).toNumber(),
  };
}

/**
 * Exact Decimal step divisibility check: (volume - minVolume) / volumeStep must be integer.
 */
export function isVolumeStepAligned(
  volume: number,
  minVolume: number,
  maxVolume: number,
  volumeStep: number
): { valid: boolean; reason?: string } {
  if (!Number.isFinite(volume) || volume <= 0) {
    return { valid: false, reason: 'VOLUME_MUST_BE_POSITIVE_FINITE' };
  }
  const v = new Decimal(volume);
  const minV = new Decimal(minVolume);
  const maxV = new Decimal(maxVolume);
  const step = new Decimal(volumeStep);
  if (v.lt(minV)) return { valid: false, reason: `VOLUME_BELOW_MIN_${minVolume}` };
  if (v.gt(maxV)) return { valid: false, reason: `VOLUME_ABOVE_MAX_${maxVolume}` };
  if (step.lte(0)) return { valid: false, reason: 'INVALID_SPEC_VOLUME_STEP' };
  const steps = v.minus(minV).div(step);
  if (!steps.isInteger()) {
    return { valid: false, reason: `VOLUME_NOT_ALIGNED_WITH_STEP_${volumeStep}` };
  }
  return { valid: true };
}

export function decimalAdd(values: ReadonlyArray<number | string>): number {
  let acc = new Decimal(0);
  for (const v of values) acc = acc.plus(new Decimal(v));
  return acc.toDecimalPlaces(6).toNumber();
}

export function decimalSub(a: number | string, b: number | string): number {
  return new Decimal(a).minus(new Decimal(b)).toDecimalPlaces(6).toNumber();
}

export function decimalMul(a: number | string, b: number | string): number {
  return new Decimal(a).times(new Decimal(b)).toDecimalPlaces(6).toNumber();
}

export function sha256Hex(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return crypto.createHash('sha256').update(text).digest('hex');
}

export function hmacSha256Hex(secret: string, message: string): string {
  return crypto.createHmac('sha256', secret).update(message).digest('hex');
}

export function timingSafeVerifyHmac(secret: string, message: string, providedHex: string): boolean {
  const expected = hmacSha256Hex(secret, message);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(providedHex, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
