/**
 * EMP-011 – SUPREME CAPITAL MANAGEMENT SPECIALIST (Version 4.0)
 * Zod Input & Output Validation Schemas (Fail-Closed Numerical Bounds & Input Hygiene)
 */
import { z } from 'zod';

const numericStringSchema = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^-?\d+(\.\d+)?$/.test(v), { message: 'Must be a valid finite decimal number' })
  .refine((v) => Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 1e15, {
    message: 'Value out of safe institutional bounds',
  });

const positiveNumericStringSchema = numericStringSchema.refine((v) => Number(v) > 0, {
  message: 'Must be strictly greater than zero',
});

const nonNegativeNumericStringSchema = numericStringSchema.refine((v) => Number(v) >= 0, {
  message: 'Must be zero or positive',
});

export const AccountSnapshotInputSchema = z.object({
  accountId: z.string().min(2).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  accountType: z.enum(['CENT', 'STANDARD', 'DEMO', 'UNKNOWN']),
  brokerAccountType: z.string().min(1).max(64),
  accountCurrency: z.string().min(3).max(10).toUpperCase(),
  displayCurrency: z.string().min(3).max(12).toUpperCase(),
  displayUnit: z.string().min(1).max(24),
  moneyScale: positiveNumericStringSchema.nullable(),
  centConversionVerified: z.boolean(),
  centVerificationSource: z.string().max(128).nullable().default(null),
  balance: nonNegativeNumericStringSchema,
  equity: nonNegativeNumericStringSchema,
  credit: nonNegativeNumericStringSchema.default('0'),
  freeMargin: numericStringSchema,
  usedMargin: nonNegativeNumericStringSchema,
  realizedPnlToday: numericStringSchema.default('0'),
  floatingPnl: numericStringSchema.default('0'),
  peakEquity: nonNegativeNumericStringSchema,
  dailyStartingEquity: positiveNumericStringSchema,
  dailyResetTimezone: z.string().min(2).max(64),
  consecutiveLosses: z.number().int().min(0).max(1000).default(0),
  leverage: z.number().int().min(1).max(5000),
  accountStatus: z.enum(['ACTIVE', 'READ_ONLY', 'HALTED', 'UNVERIFIED', 'NOT_ESTABLISHED']),
  broker: z.string().min(2).max(120),
  platform: z.string().min(2).max(64),
  accountUnitConvention: z.string().min(1).max(120),
  timestampUtc: z.string().datetime(),
  source: z.string().min(2).max(120),
});

export const BrokerSpecificationInputSchema = z.object({
  specId: z.string().min(2).max(64).regex(/^[a-zA-Z0-9_.-]+$/),
  symbol: z.string().min(3).max(20).toUpperCase(),
  contractSize: positiveNumericStringSchema,
  tickSize: positiveNumericStringSchema,
  tickValue: positiveNumericStringSchema,
  profitCurrency: z.string().min(3).max(10).toUpperCase(),
  marginCurrency: z.string().min(3).max(10).toUpperCase(),
  contractCurrency: z.string().min(3).max(10).toUpperCase(),
  minVolume: positiveNumericStringSchema,
  maxVolume: positiveNumericStringSchema,
  volumeStep: positiveNumericStringSchema,
  marginRequirementMode: z.enum(['LEVERAGE_BASED', 'FIXED_PER_LOT', 'PERCENTAGE']),
  marginRateOrLeverage: positiveNumericStringSchema,
  initialMarginPerLot: positiveNumericStringSchema.nullable().default(null),
  stopLevelPoints: nonNegativeNumericStringSchema.default('0'),
  commissionModel: z.enum(['NONE', 'PER_LOT_ROUND_TURN', 'PER_LOT_PER_SIDE', 'FIXED_PER_TRADE', 'TIERED']),
  commissionValue: nonNegativeNumericStringSchema.default('0'),
  tieredCommissionRules: z
    .array(
      z.object({
        minLots: nonNegativeNumericStringSchema,
        maxLots: positiveNumericStringSchema,
        ratePerLot: nonNegativeNumericStringSchema,
      })
    )
    .optional(),
  swapLongPerLot: numericStringSchema.default('0'),
  swapShortPerLot: numericStringSchema.default('0'),
  swapMode: z.enum(['POINTS', 'CURRENCY', 'PERCENTAGE']).default('CURRENCY'),
  tradingSessions: z
    .array(
      z.object({
        session: z.string().min(1).max(64),
        openUtc: z.string().min(4).max(16),
        closeUtc: z.string().min(4).max(16),
      })
    )
    .min(1),
  contractCalculationMode: z.enum(['FOREX_CFD', 'METALS_CFD', 'FUTURES']),
  executionSpecification: z.string().min(2).max(200),
  source: z.string().min(2).max(120),
  verified: z.boolean().default(false),
  verificationTimestampUtc: z.string().datetime(),
  version: z.string().min(1).max(32),
});

export const RiskPolicyInputSchema = z.object({
  version: z.string().min(1).max(32),
  riskBaseMode: z.enum(['BALANCE', 'EQUITY', 'MIN_BALANCE_EQUITY']),
  riskPerTradePct: positiveNumericStringSchema.refine((v) => Number(v) <= 25, 'Risk per trade cannot exceed 25%'),
  dailyRiskLimitPct: positiveNumericStringSchema.refine((v) => Number(v) <= 50, 'Daily risk limit out of bounds'),
  maxOpenRiskPct: positiveNumericStringSchema.refine((v) => Number(v) <= 75, 'Max open risk out of bounds'),
  maxDailyDrawdownPct: positiveNumericStringSchema.refine((v) => Number(v) <= 50),
  maxTotalDrawdownPct: positiveNumericStringSchema.refine((v) => Number(v) <= 80),
  maxMarginUtilizationPct: positiveNumericStringSchema.refine((v) => Number(v) <= 95),
  minFreeMarginAmount: nonNegativeNumericStringSchema,
  minMarginLevelPct: positiveNumericStringSchema.refine((v) => Number(v) >= 50),
  maxConsecutiveLosses: z.number().int().min(1).max(100),
  maxPortfolioExposureLots: positiveNumericStringSchema,
  maxGrossExposureBase: positiveNumericStringSchema,
  emergencyStopThresholdPct: positiveNumericStringSchema.refine((v) => Number(v) <= 90),
  dailyResetTimezone: z.string().min(2).max(64),
  rationale: z.string().min(5).max(500),
});

export const MarketPriceSnapshotInputSchema = z.object({
  symbol: z.string().min(3).max(20).toUpperCase(),
  bid: positiveNumericStringSchema,
  ask: positiveNumericStringSchema,
  spreadPoints: nonNegativeNumericStringSchema,
  timestampUtc: z.string().datetime(),
  source: z.string().min(2).max(120),
  maxAgeSeconds: z.number().int().min(1).max(86400).default(300),
  isDemo: z.boolean().default(true),
});

export const CurrencyRateInputSchema = z.object({
  pair: z.string().min(6).max(16).toUpperCase(),
  fromCurrency: z.string().min(3).max(10).toUpperCase(),
  toCurrency: z.string().min(3).max(10).toUpperCase(),
  rate: positiveNumericStringSchema,
  direction: z.enum(['DIRECT_MULTIPLY', 'INVERSE_DIVIDE', 'IDENTITY_1_TO_1']),
  source: z.string().min(2).max(120),
  timestampUtc: z.string().datetime(),
  maxAgeSeconds: z.number().int().min(1).max(86400).default(900),
});

export const ProposedTradeInputSchema = z.object({
  requestId: z.string().min(2).max(80).regex(/^[a-zA-Z0-9_.-]+$/),
  idempotencyKey: z.string().min(4).max(128).optional(),
  strategyId: z.string().max(64).optional(),
  submittedBy: z.string().max(64).optional(),
  symbol: z.string().min(3).max(20).toUpperCase(),
  direction: z.enum(['BUY', 'SELL']),
  entryPrice: positiveNumericStringSchema,
  stopLoss: positiveNumericStringSchema,
  takeProfit: positiveNumericStringSchema.nullable().optional(),
  requestedRiskPct: positiveNumericStringSchema.optional(),
  requestedVolumeLots: positiveNumericStringSchema.optional(),
  estimatedSlippagePoints: nonNegativeNumericStringSchema.default('0'),
  expectedHoldingDays: z.number().int().min(0).max(365).default(0),
  spreadIncludedInEntryExit: z.boolean().default(true),
  historicalObservations: z
    .array(
      z.object({
        pnl: numericStringSchema,
        timestampUtc: z.string().datetime(),
        sourceVerified: z.boolean(),
      })
    )
    .optional(),
  decisionTtlSeconds: z.number().int().min(5).max(3600).default(120),
});

export const StressTestRequestSchema = z.object({
  spreadMultiplier: positiveNumericStringSchema.default('3'),
  slippageShockPoints: nonNegativeNumericStringSchema.default('50'),
  gapShockPrice: nonNegativeNumericStringSchema.default('15'),
  consecutiveLossesCount: z.number().int().min(1).max(50).default(5),
  correlatedLossFactor: nonNegativeNumericStringSchema.default('1.5'),
  currencyShockPct: numericStringSchema.default('5'),
  marginIncreaseMultiplier: positiveNumericStringSchema.default('2'),
  equityShockPct: nonNegativeNumericStringSchema.default('10'),
  liquidityHaircutPct: nonNegativeNumericStringSchema.default('20'),
});

export const MonteCarloRequestSchema = z.object({
  simulations: z.number().int().min(50).max(10000).default(1000),
  horizonTrades: z.number().int().min(10).max(1000).default(100),
  samplingMethod: z.enum(['HISTORICAL_BOOTSTRAP', 'TRADE_SEQUENCE', 'PARAMETRIC', 'CORRELATED_RETURN']),
  seed: z.number().int().min(1).max(2147483647).default(42011),
  historicalDataPeriod: z.string().min(2).max(120),
  riskPerTradePct: positiveNumericStringSchema.default('0.5'),
  ruinThresholdPct: positiveNumericStringSchema.default('20'),
  limitBreachPct: positiveNumericStringSchema.default('6'),
  tradeReturnsPct: z.array(z.number().finite().min(-100).max(500)).min(10).max(5000),
});

export const HistoricalCsvImportSchema = z.object({
  datasetName: z.string().min(2).max(120),
  source: z.string().min(2).max(120),
  brokerSpecVersion: z.string().min(1).max(32),
  csvContent: z.string().min(10).max(2_000_000),
  slippageAssumedPoints: nonNegativeNumericStringSchema.default('10'),
});

export const RecoveryApprovalSchema = z.object({
  reason: z.string().min(5).max(500),
  verifiedConditions: z.array(z.string().min(3)).min(1),
});
