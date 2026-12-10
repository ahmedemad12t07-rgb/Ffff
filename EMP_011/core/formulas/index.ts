/**
 * EMP-011 – SUPREME CAPITAL MANAGEMENT SPECIALIST (Version 4.0)
 * Central Deterministic Financial Formula Registry (F-001 through F-028)
 * Arbitrary-precision Decimal.js arithmetic — zero binary floating-point monetary decisions.
 */
import Decimal from 'decimal.js';
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export interface FormulaSpec {
  formulaId: string;
  name: string;
  definition: string;
  mathematicalExpression: string;
  inputs: string[];
  outputs: string[];
  units: string;
  validation: string;
  edgeCases: string[];
  testCases: Array<{ inputs: Record<string, string | number>; expected: string }>;
  formulaVersion: string;
}

export class FormulaValidationError extends Error {
  readonly formulaId: string;
  readonly code: string;
  constructor(formulaId: string, code: string, message: string) {
    super(`[${formulaId}] ${code}: ${message}`);
    this.formulaId = formulaId;
    this.code = code;
  }
}

export function D(value: Decimal.Value): Decimal {
  try {
    const d = new Decimal(value);
    if (!d.isFinite()) {
      throw new Error('Non-finite decimal');
    }
    return d;
  } catch {
    throw new FormulaValidationError('DECIMAL', 'INVALID_NUMBER', `Invalid decimal input: ${String(value)}`);
  }
}

export function assertPositiveDenominator(formulaId: string, denom: Decimal, label: string): void {
  if (denom.lte(0)) {
    throw new FormulaValidationError(
      formulaId,
      'INVALID_OR_ZERO_DENOMINATOR',
      `${label} must be strictly > 0 (received ${denom.toString()})`
    );
  }
}

// F-001 Risk Amount: R = Approved Risk Base * (Approved Risk Percentage / 100)
export function f001RiskAmount(approvedRiskBase: Decimal.Value, approvedRiskPct: Decimal.Value): Decimal {
  const base = D(approvedRiskBase);
  const pct = D(approvedRiskPct);
  if (base.lte(0)) throw new FormulaValidationError('F-001', 'INVALID_RISK_BASE', 'Approved risk base must be > 0');
  if (pct.lte(0) || pct.gt(100)) {
    throw new FormulaValidationError('F-001', 'INVALID_RISK_PCT', 'Approved risk percentage must be in (0, 100]');
  }
  return base.mul(pct).div(100);
}

// F-002 Risk Percentage: (Monetary Risk / Risk Base) * 100
export function f002RiskPercentage(monetaryRisk: Decimal.Value, riskBase: Decimal.Value): Decimal {
  const risk = D(monetaryRisk);
  const base = D(riskBase);
  assertPositiveDenominator('F-002', base, 'Risk Base');
  if (risk.lt(0)) throw new FormulaValidationError('F-002', 'NEGATIVE_RISK', 'Monetary risk cannot be negative');
  return risk.div(base).mul(100);
}

// F-003 Stop Loss Distance: |Entry - StopLoss|
export function f003StopLossDistance(
  entryPrice: Decimal.Value,
  stopLoss: Decimal.Value,
  direction: 'BUY' | 'SELL'
): Decimal {
  const entry = D(entryPrice);
  const sl = D(stopLoss);
  if (entry.lte(0) || sl.lte(0)) {
    throw new FormulaValidationError('F-003', 'INVALID_PRICE', 'Entry and stop loss must be > 0');
  }
  if (direction === 'BUY' && sl.gte(entry)) {
    throw new FormulaValidationError('F-003', 'INVALID_BUY_STOP', 'For BUY, stopLoss must be strictly below entryPrice');
  }
  if (direction === 'SELL' && sl.lte(entry)) {
    throw new FormulaValidationError('F-003', 'INVALID_SELL_STOP', 'For SELL, stopLoss must be strictly above entryPrice');
  }
  return entry.sub(sl).abs();
}

// F-004 Tick Count: StopDistance / TickSize
export function f004TickCount(stopDistance: Decimal.Value, tickSize: Decimal.Value): Decimal {
  const dist = D(stopDistance);
  const tick = D(tickSize);
  assertPositiveDenominator('F-004', tick, 'Tick Size');
  if (dist.lt(0)) throw new FormulaValidationError('F-004', 'NEGATIVE_DISTANCE', 'Stop distance cannot be negative');
  return dist.div(tick);
}

// F-005 Tick Value Conversion: TickValue * ConversionFactor
export function f005TickValueConversion(
  tickValueProfitCurrency: Decimal.Value,
  conversionRate: Decimal.Value,
  direction: 'DIRECT_MULTIPLY' | 'INVERSE_DIVIDE' | 'IDENTITY_1_TO_1'
): Decimal {
  const tv = D(tickValueProfitCurrency);
  const rate = D(conversionRate);
  if (tv.lte(0)) throw new FormulaValidationError('F-005', 'INVALID_TICK_VALUE', 'Tick value must be > 0');
  assertPositiveDenominator('F-005', rate, 'Conversion Rate');
  if (direction === 'IDENTITY_1_TO_1') return tv;
  if (direction === 'DIRECT_MULTIPLY') return tv.mul(rate);
  return tv.div(rate);
}

// F-006 Estimated Loss Per Volume Unit: (TickCount * TickValueAccountCurrency) + NonEmbeddedSpreadCost + CommissionPerLot + SlippageCost + SwapCost
export function f006EstimatedLossPerVolumeUnit(params: {
  tickCount: Decimal.Value;
  tickValueAccountCurrency: Decimal.Value;
  spreadCostPerLot?: Decimal.Value;
  commissionPerLot?: Decimal.Value;
  slippageCostPerLot?: Decimal.Value;
  swapCostPerLot?: Decimal.Value;
}): Decimal {
  const tc = D(params.tickCount);
  const tv = D(params.tickValueAccountCurrency);
  const spread = D(params.spreadCostPerLot ?? 0);
  const comm = D(params.commissionPerLot ?? 0);
  const slip = D(params.slippageCostPerLot ?? 0);
  const swap = D(params.swapCostPerLot ?? 0);
  if (tc.lte(0) || tv.lte(0)) {
    throw new FormulaValidationError('F-006', 'INVALID_UNIT_LOSS_INPUTS', 'TickCount and TickValue must be > 0');
  }
  if (spread.lt(0) || comm.lt(0) || slip.lt(0) || swap.lt(0)) {
    throw new FormulaValidationError('F-006', 'NEGATIVE_COST', 'Cost components cannot be negative');
  }
  const loss = tc.mul(tv).add(spread).add(comm).add(slip).add(swap);
  assertPositiveDenominator('F-006', loss, 'Estimated Loss Per Volume Unit');
  return loss;
}

// F-007 Position Sizing: RawVolume = AllowedMonetaryRisk / EstimatedLossPerVolumeUnit
export function f007PositionSizing(allowedRisk: Decimal.Value, lossPerVolumeUnit: Decimal.Value): Decimal {
  const r = D(allowedRisk);
  const l = D(lossPerVolumeUnit);
  if (r.lte(0)) throw new FormulaValidationError('F-007', 'INVALID_RISK_BUDGET', 'Allowed risk must be > 0');
  assertPositiveDenominator('F-007', l, 'Estimated Loss Per Volume Unit');
  return r.div(l);
}

// F-008 Volume Rounding (ALWAYS DOWNWARD to discrete broker step)
export function f008VolumeRoundingDown(rawVolume: Decimal.Value, volumeStep: Decimal.Value): Decimal {
  const raw = D(rawVolume);
  const step = D(volumeStep);
  assertPositiveDenominator('F-008', step, 'Volume Step');
  if (raw.lt(0)) return new Decimal(0);
  return raw.div(step).floor().mul(step);
}

// F-009 Gross Exposure: Sum(|Volume_i * ContractSize_i * Price_i * Conversion_i|)
export function f009GrossExposure(notionalValues: Decimal.Value[]): Decimal {
  return notionalValues.reduce<Decimal>((acc, v) => acc.add(D(v).abs()), new Decimal(0));
}

// F-010 Net Exposure: Sum(SignedNotional_i)
export function f010NetExposure(signedNotionals: Decimal.Value[]): Decimal {
  return signedNotionals.reduce<Decimal>((acc, v) => acc.add(D(v)), new Decimal(0));
}

// F-011 Total Open Risk: Sum(PositionRisk_i) + Sum(PendingRisk_j) + ProposedRisk
export function f011TotalOpenRisk(risks: Decimal.Value[]): Decimal {
  return risks.reduce<Decimal>((acc, v) => {
    const d = D(v);
    if (d.lt(0)) throw new FormulaValidationError('F-011', 'NEGATIVE_POSITION_RISK', 'Individual risk cannot be negative');
    return acc.add(d);
  }, new Decimal(0));
}

// F-012 Daily Drawdown: max(0, (DailyStartEquity - CurrentEquity) / DailyStartEquity * 100)
export function f012DailyDrawdownPct(dailyStartEquity: Decimal.Value, currentEquity: Decimal.Value): Decimal {
  const start = D(dailyStartEquity);
  const current = D(currentEquity);
  assertPositiveDenominator('F-012', start, 'Daily Starting Equity');
  const diff = start.sub(current);
  if (diff.lte(0)) return new Decimal(0);
  return diff.div(start).mul(100);
}

// F-013 Maximum Drawdown: max(0, (PeakEquity - CurrentEquity) / PeakEquity * 100)
export function f013MaximumDrawdownPct(peakEquity: Decimal.Value, currentEquity: Decimal.Value): Decimal {
  const peak = D(peakEquity);
  const current = D(currentEquity);
  assertPositiveDenominator('F-013', peak, 'Peak Equity');
  const diff = peak.sub(current);
  if (diff.lte(0)) return new Decimal(0);
  return diff.div(peak).mul(100);
}

// F-014 Recovery Percentage: RecoveredAmount / PreviousDrawdownAmount * 100
export function f014RecoveryPercentage(recoveredAmount: Decimal.Value, previousDrawdownAmount: Decimal.Value): Decimal {
  const rec = D(recoveredAmount);
  const prevDd = D(previousDrawdownAmount);
  assertPositiveDenominator('F-014', prevDd, 'Previous Drawdown Amount');
  if (rec.lt(0)) throw new FormulaValidationError('F-014', 'NEGATIVE_RECOVERY', 'Recovered amount cannot be negative');
  return Decimal.min(rec.div(prevDd).mul(100), new Decimal(100));
}

// F-015 Free Margin: Equity - UsedMargin
export function f015FreeMargin(equity: Decimal.Value, usedMargin: Decimal.Value): Decimal {
  return D(equity).sub(D(usedMargin));
}

// F-016 Used Margin: Lots * ContractSize * Price * Conv / Leverage (or FixedPerLot * Lots)
export function f016UsedMargin(params: {
  mode: 'LEVERAGE_BASED' | 'FIXED_PER_LOT' | 'PERCENTAGE';
  lots: Decimal.Value;
  contractSize: Decimal.Value;
  price: Decimal.Value;
  rateOrLeverage: Decimal.Value;
  conversionRate?: Decimal.Value;
  fixedPerLot?: Decimal.Value | null;
}): Decimal {
  const lots = D(params.lots);
  if (lots.lt(0)) throw new FormulaValidationError('F-016', 'NEGATIVE_LOTS', 'Lots cannot be negative');
  if (params.mode === 'FIXED_PER_LOT') {
    if (params.fixedPerLot == null) {
      throw new FormulaValidationError('F-016', 'MISSING_FIXED_MARGIN', 'initialMarginPerLot required for FIXED_PER_LOT');
    }
    return lots.mul(D(params.fixedPerLot));
  }
  const conv = D(params.conversionRate ?? 1);
  const notional = lots.mul(D(params.contractSize)).mul(D(params.price)).mul(conv);
  if (params.mode === 'PERCENTAGE') {
    return notional.mul(D(params.rateOrLeverage)).div(100);
  }
  const lev = D(params.rateOrLeverage);
  assertPositiveDenominator('F-016', lev, 'Broker Leverage');
  return notional.div(lev);
}

// F-017 Margin Level: (Equity / UsedMargin) * 100
export function f017MarginLevelPct(equity: Decimal.Value, usedMargin: Decimal.Value): Decimal | null {
  const eq = D(equity);
  const used = D(usedMargin);
  if (used.eq(0)) return null; // Explicitly null when zero used margin (infinite / undefined ratio)
  assertPositiveDenominator('F-017', used, 'Used Margin');
  return eq.div(used).mul(100);
}

// F-018 Margin Utilization: (UsedMargin / Equity) * 100
export function f018MarginUtilizationPct(usedMargin: Decimal.Value, equity: Decimal.Value): Decimal {
  const used = D(usedMargin);
  const eq = D(equity);
  assertPositiveDenominator('F-018', eq, 'Account Equity');
  return used.div(eq).mul(100);
}

// F-019 Trading Cost: Spread + Commission + Swap + Slippage + ExecutionFees (prevent double counting)
export function f019TradingCost(params: {
  spreadCost: Decimal.Value;
  commissionCost: Decimal.Value;
  swapCost: Decimal.Value;
  slippageCost: Decimal.Value;
  executionFees: Decimal.Value;
  spreadAlreadyInEntryExit: boolean;
}): Decimal {
  const spread = params.spreadAlreadyInEntryExit ? new Decimal(0) : D(params.spreadCost);
  return spread
    .add(D(params.commissionCost))
    .add(D(params.swapCost))
    .add(D(params.slippageCost))
    .add(D(params.executionFees));
}

// F-020 Currency Conversion (with Cent display scaling if verified)
export function f020CurrencyConversion(params: {
  amount: Decimal.Value;
  rate: Decimal.Value;
  direction: 'DIRECT_MULTIPLY' | 'INVERSE_DIVIDE' | 'IDENTITY_1_TO_1';
}): Decimal {
  const amt = D(params.amount);
  const rate = D(params.rate);
  assertPositiveDenominator('F-020', rate, 'Currency Conversion Rate');
  if (params.direction === 'IDENTITY_1_TO_1') return amt;
  if (params.direction === 'DIRECT_MULTIPLY') return amt.mul(rate);
  return amt.div(rate);
}

// F-021 Risk/Reward: PotentialReward / PotentialLoss
export function f021RiskReward(potentialReward: Decimal.Value, potentialLoss: Decimal.Value): Decimal {
  const rew = D(potentialReward);
  const loss = D(potentialLoss);
  assertPositiveDenominator('F-021', loss, 'Potential Loss');
  if (rew.lt(0)) throw new FormulaValidationError('F-021', 'NEGATIVE_REWARD', 'Potential reward cannot be negative');
  return rew.div(loss);
}

// F-022 Expectancy: E = (WinProb * AvgWin) - (LossProb * AvgLoss)
export function f022Expectancy(winProbability: Decimal.Value, avgWin: Decimal.Value, avgLoss: Decimal.Value): Decimal {
  const wp = D(winProbability);
  if (wp.lt(0) || wp.gt(1)) {
    throw new FormulaValidationError('F-022', 'INVALID_PROBABILITY', 'Win probability must be in [0, 1]');
  }
  const lp = new Decimal(1).sub(wp);
  return wp.mul(D(avgWin)).sub(lp.mul(D(avgLoss).abs()));
}

// F-023 Profit Factor: GrossProfit / GrossLoss
export function f023ProfitFactor(grossProfit: Decimal.Value, grossLossAbs: Decimal.Value): Decimal {
  const gp = D(grossProfit);
  const gl = D(grossLossAbs).abs();
  assertPositiveDenominator('F-023', gl, 'Gross Loss');
  return gp.div(gl);
}

// F-024 Consecutive Loss Impact: RemainingRatio = (1 - r)^n, DrawdownImpact = 1 - (1 - r)^n
export function f024ConsecutiveLossImpactPct(riskPctPerTrade: Decimal.Value, consecutiveLosses: number): Decimal {
  const r = D(riskPctPerTrade).div(100);
  if (r.lte(0) || r.gte(1)) {
    throw new FormulaValidationError('F-024', 'INVALID_RISK_FRACTION', 'Risk per trade % must be in (0, 100)');
  }
  if (!Number.isInteger(consecutiveLosses) || consecutiveLosses < 0) {
    throw new FormulaValidationError('F-024', 'INVALID_STREAK', 'Consecutive losses must be non-negative integer');
  }
  const survival = new Decimal(1).sub(r).pow(consecutiveLosses);
  return new Decimal(1).sub(survival).mul(100);
}

// F-025 Portfolio Concentration: (SingleSymbolOrGroupExposure / TotalPortfolioExposure) * 100
export function f025PortfolioConcentrationPct(componentExposure: Decimal.Value, totalExposure: Decimal.Value): Decimal {
  const comp = D(componentExposure).abs();
  const total = D(totalExposure).abs();
  assertPositiveDenominator('F-025', total, 'Total Portfolio Exposure');
  return comp.div(total).mul(100);
}

// F-026 Correlation Risk: Portfolio Variance Risk = sqrt(w1^2 + w2^2 + 2*rho*w1*w2)
export function f026CorrelationRisk(riskA: Decimal.Value, riskB: Decimal.Value, correlationRho: Decimal.Value): Decimal {
  const r1 = D(riskA);
  const r2 = D(riskB);
  const rho = D(correlationRho);
  if (rho.lt(-1) || rho.gt(1)) {
    throw new FormulaValidationError('F-026', 'INVALID_CORRELATION', 'Correlation coefficient must be in [-1, 1]');
  }
  const variance = r1.pow(2).add(r2.pow(2)).add(rho.mul(2).mul(r1).mul(r2));
  if (variance.lte(0)) return new Decimal(0);
  return variance.sqrt();
}

// F-027 Stress Loss: BaseLoss + SpreadShock + SlippageShock + GapLoss + CurrencyShock + CorrelatedLoss
export function f027StressLoss(components: Decimal.Value[]): Decimal {
  return components.reduce<Decimal>((acc, v) => acc.add(D(v).abs()), new Decimal(0));
}

// F-028 Monte Carlo Risk Distribution Summary (Quantiles from deterministic simulation array)
export function f028MonteCarloDistribution(values: number[]): {
  mean: Decimal;
  p50: Decimal;
  p95: Decimal;
  p99: Decimal;
  max: Decimal;
} {
  if (values.length === 0) {
    throw new FormulaValidationError('F-028', 'EMPTY_SIMULATION_RESULTS', 'Cannot summarize empty simulation distribution');
  }
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (q: number) => Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))));
  const sum = sorted.reduce((acc, v) => acc.add(D(v)), new Decimal(0));
  return {
    mean: sum.div(sorted.length),
    p50: D(sorted[idx(0.5)]),
    p95: D(sorted[idx(0.95)]),
    p99: D(sorted[idx(0.99)]),
    max: D(sorted[sorted.length - 1]),
  };
}

export const FORMULA_REGISTRY: FormulaSpec[] = [
  {
    formulaId: 'F-001',
    name: 'Risk Amount',
    definition: 'Maximum allowed monetary risk for a single trade based on approved risk base and percentage.',
    mathematicalExpression: 'R = ApprovedRiskBase * (ApprovedRiskPercentage / 100)',
    inputs: ['approvedRiskBase', 'approvedRiskPct'],
    outputs: ['riskAmount'],
    units: 'Account Currency',
    validation: 'approvedRiskBase > 0 AND 0 < approvedRiskPct <= 100',
    edgeCases: ['Zero or negative base rejected', 'Zero or >100% rejected'],
    testCases: [{ inputs: { approvedRiskBase: '10000', approvedRiskPct: '1' }, expected: '100' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-002',
    name: 'Risk Percentage',
    definition: 'Percentage of risk base placed at risk.',
    mathematicalExpression: 'RiskPct = (MonetaryRisk / RiskBase) * 100',
    inputs: ['monetaryRisk', 'riskBase'],
    outputs: ['riskPct'],
    units: 'Percent (%)',
    validation: 'riskBase > 0 AND monetaryRisk >= 0',
    edgeCases: ['Zero denominator rejected explicitly'],
    testCases: [{ inputs: { monetaryRisk: '50', riskBase: '10000' }, expected: '0.5' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-003',
    name: 'Stop Loss Distance',
    definition: 'Absolute price distance between entry and stop-loss with directional validity check.',
    mathematicalExpression: 'Distance = |EntryPrice - StopLoss|',
    inputs: ['entryPrice', 'stopLoss', 'direction'],
    outputs: ['stopDistance'],
    units: 'Price Points',
    validation: 'BUY requires stopLoss < entryPrice; SELL requires stopLoss > entryPrice',
    edgeCases: ['Equal entry and stop rejected', 'Wrong-side stop rejected'],
    testCases: [{ inputs: { entryPrice: '2650', stopLoss: '2640', direction: 'BUY' }, expected: '10' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-004',
    name: 'Tick Count',
    definition: 'Number of discrete broker ticks in the stop distance.',
    mathematicalExpression: 'TickCount = StopDistance / TickSize',
    inputs: ['stopDistance', 'tickSize'],
    outputs: ['tickCount'],
    units: 'Ticks',
    validation: 'tickSize > 0 AND stopDistance >= 0',
    edgeCases: ['Zero tickSize rejected'],
    testCases: [{ inputs: { stopDistance: '10', tickSize: '0.01' }, expected: '1000' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-005',
    name: 'Tick Value Conversion',
    definition: 'Converts profit-currency tick value per lot into account currency.',
    mathematicalExpression: 'TickValueAcct = TickValue * Rate (DIRECT) or TickValue / Rate (INVERSE)',
    inputs: ['tickValueProfitCurrency', 'conversionRate', 'direction'],
    outputs: ['tickValueAccountCurrency'],
    units: 'Account Currency / Tick / Lot',
    validation: 'tickValue > 0 AND conversionRate > 0',
    edgeCases: ['Missing/stale/zero rate fails closed'],
    testCases: [{ inputs: { tickValueProfitCurrency: '1', conversionRate: '1', direction: 'IDENTITY_1_TO_1' }, expected: '1' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-006',
    name: 'Estimated Loss Per Volume Unit',
    definition: 'Total monetary loss of 1.00 lot at stop-loss including non-embedded costs.',
    mathematicalExpression: 'LossPerLot = (TickCount * TickValueAcct) + SpreadNonEmbedded + Commission + Slippage + Swap',
    inputs: ['tickCount', 'tickValueAccountCurrency', 'spreadCostPerLot', 'commissionPerLot', 'slippageCostPerLot', 'swapCostPerLot'],
    outputs: ['lossPerLot'],
    units: 'Account Currency / Lot',
    validation: 'tickCount > 0, tickValue > 0, costs >= 0',
    edgeCases: ['Negative costs rejected; spread double-count prevented'],
    testCases: [{ inputs: { tickCount: '1000', tickValueAccountCurrency: '1', commissionPerLot: '7' }, expected: '1007' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-007',
    name: 'Position Sizing',
    definition: 'Maximum continuous volume allowed before broker step discretization.',
    mathematicalExpression: 'RawVolume = AllowedMonetaryRisk / EstimatedLossPerVolumeUnit',
    inputs: ['allowedRisk', 'lossPerVolumeUnit'],
    outputs: ['rawVolume'],
    units: 'Lots',
    validation: 'allowedRisk > 0 AND lossPerVolumeUnit > 0',
    edgeCases: ['Zero unit loss rejected'],
    testCases: [{ inputs: { allowedRisk: '100', lossPerVolumeUnit: '1000' }, expected: '0.1' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-008',
    name: 'Volume Rounding',
    definition: 'Strict downward floor to valid broker volume step (never rounds upward).',
    mathematicalExpression: 'FlooredVolume = floor(RawVolume / VolumeStep) * VolumeStep',
    inputs: ['rawVolume', 'volumeStep'],
    outputs: ['flooredVolume'],
    units: 'Lots',
    validation: 'volumeStep > 0',
    edgeCases: ['Volume below minVolume stays < minVolume and is rejected, never bumped up'],
    testCases: [{ inputs: { rawVolume: '0.099', volumeStep: '0.01' }, expected: '0.09' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-009',
    name: 'Gross Exposure',
    definition: 'Sum of absolute notional exposure across all active positions.',
    mathematicalExpression: 'GrossExposure = sum(|Notional_i|)',
    inputs: ['notionalValues'],
    outputs: ['grossExposure'],
    units: 'Account Currency',
    validation: 'Finite decimals',
    edgeCases: ['Empty portfolio returns 0'],
    testCases: [{ inputs: { n1: '26500', n2: '-13250' }, expected: '39750' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-010',
    name: 'Net Exposure',
    definition: 'Directional net notional exposure (long positive, short negative).',
    mathematicalExpression: 'NetExposure = sum(SignedNotional_i)',
    inputs: ['signedNotionals'],
    outputs: ['netExposure'],
    units: 'Account Currency',
    validation: 'Finite decimals',
    edgeCases: ['Hedged long/short offset reflected in net while gross preserves total size'],
    testCases: [{ inputs: { n1: '26500', n2: '-13250' }, expected: '13250' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-011',
    name: 'Total Open Risk',
    definition: 'Aggregate monetary risk of open positions, pending orders, and proposed trade.',
    mathematicalExpression: 'TotalOpenRisk = sum(OpenRisk_i) + sum(PendingRisk_j) + ProposedRisk',
    inputs: ['risks'],
    outputs: ['totalOpenRisk'],
    units: 'Account Currency',
    validation: 'Every risk item >= 0; duplicate position IDs blocked before summation',
    edgeCases: ['Duplicate position rejected'],
    testCases: [{ inputs: { open: '50', proposed: '25' }, expected: '75' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-012',
    name: 'Daily Drawdown',
    definition: 'Percentage equity decline from approved daily reset reference equity.',
    mathematicalExpression: 'DailyDD = max(0, (DailyStartEquity - CurrentEquity) / DailyStartEquity * 100)',
    inputs: ['dailyStartEquity', 'currentEquity'],
    outputs: ['dailyDrawdownPct'],
    units: 'Percent (%)',
    validation: 'dailyStartEquity > 0',
    edgeCases: ['Positive daily gain clamps drawdown to 0%'],
    testCases: [{ inputs: { dailyStartEquity: '10000', currentEquity: '9800' }, expected: '2' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-013',
    name: 'Maximum Drawdown',
    definition: 'Peak-to-valley percentage drawdown from historical peak equity.',
    mathematicalExpression: 'MaxDD = max(0, (PeakEquity - CurrentEquity) / PeakEquity * 100)',
    inputs: ['peakEquity', 'currentEquity'],
    outputs: ['maxDrawdownPct'],
    units: 'Percent (%)',
    validation: 'peakEquity > 0',
    edgeCases: ['New equity high returns 0%'],
    testCases: [{ inputs: { peakEquity: '10000', currentEquity: '9400' }, expected: '6' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-014',
    name: 'Recovery Percentage',
    definition: 'Percentage of prior drawdown recovered.',
    mathematicalExpression: 'Recovery = min(100, RecoveredAmount / PreviousDrawdownAmount * 100)',
    inputs: ['recoveredAmount', 'previousDrawdownAmount'],
    outputs: ['recoveryPct'],
    units: 'Percent (%)',
    validation: 'previousDrawdownAmount > 0 AND recoveredAmount >= 0',
    edgeCases: ['Zero drawdown throws explicit invalid denominator error'],
    testCases: [{ inputs: { recoveredAmount: '300', previousDrawdownAmount: '600' }, expected: '50' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-015',
    name: 'Free Margin',
    definition: 'Remaining equity available to support new margin requirements.',
    mathematicalExpression: 'FreeMargin = Equity - UsedMargin',
    inputs: ['equity', 'usedMargin'],
    outputs: ['freeMargin'],
    units: 'Account Currency',
    validation: 'Finite decimals',
    edgeCases: ['Negative free margin indicates margin call / distress'],
    testCases: [{ inputs: { equity: '10000', usedMargin: '1500' }, expected: '8500' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-016',
    name: 'Used Margin',
    definition: 'Margin required by verified broker specifications.',
    mathematicalExpression: 'UsedMargin = (Lots * ContractSize * Price * Conv) / Leverage (or FixedPerLot * Lots)',
    inputs: ['mode', 'lots', 'contractSize', 'price', 'rateOrLeverage', 'conversionRate', 'fixedPerLot'],
    outputs: ['usedMargin'],
    units: 'Account Currency',
    validation: 'lots >= 0 AND leverage > 0',
    edgeCases: ['Missing fixed margin or zero leverage rejected'],
    testCases: [{ inputs: { lots: '0.1', contractSize: '100', price: '2650', leverage: '100' }, expected: '265' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-017',
    name: 'Margin Level',
    definition: 'Account equity relative to used margin expressed as percentage.',
    mathematicalExpression: 'MarginLevel = (Equity / UsedMargin) * 100',
    inputs: ['equity', 'usedMargin'],
    outputs: ['marginLevelPct'],
    units: 'Percent (%)',
    validation: 'Returns null explicitly when UsedMargin = 0 (never divides by zero)',
    edgeCases: ['Zero used margin handled explicitly without Infinity/NaN'],
    testCases: [{ inputs: { equity: '10000', usedMargin: '500' }, expected: '2000' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-018',
    name: 'Margin Utilization',
    definition: 'Proportion of account equity locked as margin.',
    mathematicalExpression: 'MarginUtilization = (UsedMargin / Equity) * 100',
    inputs: ['usedMargin', 'equity'],
    outputs: ['marginUtilizationPct'],
    units: 'Percent (%)',
    validation: 'equity > 0',
    edgeCases: ['Zero equity fails closed'],
    testCases: [{ inputs: { usedMargin: '500', equity: '10000' }, expected: '5' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-019',
    name: 'Trading Cost',
    definition: 'Total transaction cost separating actual vs estimated and preventing spread double counting.',
    mathematicalExpression: 'TotalCost = (spreadIncluded ? 0 : Spread) + Commission + Swap + Slippage + Fees',
    inputs: ['spreadCost', 'commissionCost', 'swapCost', 'slippageCost', 'executionFees', 'spreadAlreadyInEntryExit'],
    outputs: ['totalCost'],
    units: 'Account Currency',
    validation: 'All components >= 0',
    edgeCases: ['Spread excluded when already embedded in bid/ask entry & exit'],
    testCases: [{ inputs: { spreadCost: '2', commissionCost: '7', spreadAlreadyInEntryExit: 1 }, expected: '7' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-020',
    name: 'Currency Conversion',
    definition: 'Converts monetary amounts using verified rate and explicit conversion direction.',
    mathematicalExpression: 'Converted = Amount * Rate (DIRECT) or Amount / Rate (INVERSE)',
    inputs: ['amount', 'rate', 'direction'],
    outputs: ['convertedAmount'],
    units: 'Target Currency',
    validation: 'rate > 0',
    edgeCases: ['Zero or negative rate rejected'],
    testCases: [{ inputs: { amount: '100', rate: '0.8', direction: 'INVERSE_DIVIDE' }, expected: '125' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-021',
    name: 'Risk/Reward',
    definition: 'Ratio of potential monetary reward to potential monetary loss.',
    mathematicalExpression: 'RR = PotentialReward / PotentialLoss',
    inputs: ['potentialReward', 'potentialLoss'],
    outputs: ['riskRewardRatio'],
    units: 'Ratio',
    validation: 'potentialLoss > 0 AND potentialReward >= 0',
    edgeCases: ['Zero potential loss rejected'],
    testCases: [{ inputs: { potentialReward: '300', potentialLoss: '100' }, expected: '3' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-022',
    name: 'Expectancy',
    definition: 'Expected monetary outcome per trade based on verified historical observations.',
    mathematicalExpression: 'E = (WinProb * AvgWin) - ((1 - WinProb) * |AvgLoss|)',
    inputs: ['winProbability', 'avgWin', 'avgLoss'],
    outputs: ['expectancy'],
    units: 'Account Currency / Trade',
    validation: '0 <= winProbability <= 1',
    edgeCases: ['Unverified observation source excluded'],
    testCases: [{ inputs: { winProbability: '0.5', avgWin: '200', avgLoss: '100' }, expected: '50' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-023',
    name: 'Profit Factor',
    definition: 'Ratio of total gross winning profit to total gross losing loss.',
    mathematicalExpression: 'PF = GrossProfit / |GrossLoss|',
    inputs: ['grossProfit', 'grossLossAbs'],
    outputs: ['profitFactor'],
    units: 'Ratio',
    validation: '|GrossLoss| > 0',
    edgeCases: ['Zero gross loss explicitly flagged rather than Infinity'],
    testCases: [{ inputs: { grossProfit: '2500', grossLossAbs: '1000' }, expected: '2.5' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-024',
    name: 'Consecutive Loss Impact',
    definition: 'Compounding percentage capital depletion over N consecutive stop-outs.',
    mathematicalExpression: 'ImpactPct = (1 - (1 - r)^n) * 100',
    inputs: ['riskPctPerTrade', 'consecutiveLosses'],
    outputs: ['impactPct'],
    units: 'Percent (%)',
    validation: '0 < riskPctPerTrade < 100 AND consecutiveLosses >= 0 integer',
    edgeCases: ['Never recommends increasing risk after losses'],
    testCases: [{ inputs: { riskPctPerTrade: '1', consecutiveLosses: 5 }, expected: '4.90099501' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-025',
    name: 'Portfolio Concentration',
    definition: 'Share of total portfolio exposure concentrated in a single symbol or directional group.',
    mathematicalExpression: 'Concentration = (ComponentExposure / TotalExposure) * 100',
    inputs: ['componentExposure', 'totalExposure'],
    outputs: ['concentrationPct'],
    units: 'Percent (%)',
    validation: 'totalExposure > 0',
    edgeCases: ['Zero exposure explicitly guarded'],
    testCases: [{ inputs: { componentExposure: '10000', totalExposure: '20000' }, expected: '50' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-026',
    name: 'Correlation Risk',
    definition: 'Joint portfolio risk accounting for cross-position correlation coefficient.',
    mathematicalExpression: 'JointRisk = sqrt(r1^2 + r2^2 + 2 * rho * r1 * r2)',
    inputs: ['riskA', 'riskB', 'correlationRho'],
    outputs: ['jointRisk'],
    units: 'Account Currency',
    validation: '-1 <= rho <= 1',
    edgeCases: ['Assumes correlation can break down during stress (rho -> 1)'],
    testCases: [{ inputs: { riskA: '100', riskB: '100', correlationRho: '1' }, expected: '200' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-027',
    name: 'Stress Loss',
    definition: 'Aggregate loss under severe spread, slippage, gap, currency, and correlation shocks.',
    mathematicalExpression: 'StressLoss = sum(|ShockComponent_k|)',
    inputs: ['components'],
    outputs: ['stressLoss'],
    units: 'Account Currency',
    validation: 'Finite decimals',
    edgeCases: ['Includes gap beyond stop-loss'],
    testCases: [{ inputs: { base: '100', gap: '150', spread: '20' }, expected: '270' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
  {
    formulaId: 'F-028',
    name: 'Monte Carlo Risk Distribution',
    definition: 'Empirical quantiles (mean, p50, p95, p99, max) across seeded stochastic equity paths.',
    mathematicalExpression: 'Q_p = sorted[floor(p * (N - 1))]',
    inputs: ['values'],
    outputs: ['mean', 'p50', 'p95', 'p99', 'max'],
    units: 'Percent (%)',
    validation: 'Non-empty finite array',
    edgeCases: ['Simulated probabilities are never represented as guarantees'],
    testCases: [{ inputs: { values: '1,2,3,4,5' }, expected: 'mean=3,p50=3,p99=5' }],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
  },
];
