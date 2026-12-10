/**
 * EMP-015 – Zod Input Validation Schemas
 */
import { z } from 'zod';
import { EMP015_IDENTITY, MONTE_CARLO_DEFAULTS } from '../config/constants.ts';

export const IdempotencyKeySchema = z
  .string()
  .trim()
  .min(4)
  .max(128)
  .regex(/^[a-zA-Z0-9_.:-]+$/);

export const TimeframeSchema = z.enum(EMP015_IDENTITY.supportedTimeframes);

export const ContractSpecInputSchema = z.object({
  specId: z.string().min(2).max(80).default('XAUUSD-CENT-VERIFIED'),
  symbol: z.literal('XAUUSD').default('XAUUSD'),
  accountType: z.literal('CENT_ACCOUNT').default('CENT_ACCOUNT'),
  accountCurrency: z.literal('USC').default('USC'),
  contractSizeOz: z.number().positive().max(10_000),
  centsPerUsd: z.number().positive().max(1_000).default(100),
  tickSize: z.number().positive().max(10),
  tickValueUsc: z.number().positive().max(100_000),
  pipSize: z.number().positive().max(10).default(0.1),
  minLot: z.number().positive().max(100).default(0.01),
  lotStep: z.number().positive().max(10).default(0.01),
  maxLot: z.number().positive().max(1000).default(50),
  verified: z.boolean(),
  source: z.string().min(2).max(120),
});

export const StrategyParamsSchema = z.object({
  versionTag: z.string().min(1).max(32).default('1.0.0'),
  fastMa: z.number().int().min(3).max(100).default(20),
  slowMa: z.number().int().min(6).max(300).default(50),
  atrPeriod: z.number().int().min(5).max(50).default(14),
  atrMultSl: z.number().positive().max(10).default(1.5),
  rrRatio: z.number().positive().max(10).default(2.2),
  rsiPeriod: z.number().int().min(5).max(50).default(14),
  rsiMin: z.number().min(0).max(50).default(30),
  rsiMax: z.number().min(50).max(100).default(70),
  riskPerTradePct: z.number().min(0.05).max(5.0).default(0.5),
});

export const CostModelSchema = z.object({
  spreadPips: z.number().min(0).max(200).default(2.5),
  commissionPerLotUsc: z.number().min(0).max(10_000).default(700),
  slippagePips: z.number().min(0).max(100).default(0.5),
  swapPerNightUsc: z.number().min(0).max(5_000).default(0),
});

export const EvaluateStrategySchema = z.object({
  idempotencyKey: IdempotencyKeySchema,
  strategyId: z.string().min(2).max(64).default('STRAT-001'),
  timeframe: TimeframeSchema.default('M15'),
  initialBalanceUsc: z.number().positive().max(100_000_000).default(100_000), // 100,000 USC = $1,000
  dataClassification: z.enum(['VERIFIED_MARKET_DATA', 'SYNTHETIC_TEST_DATA']).default('SYNTHETIC_TEST_DATA'),
  contractSpec: ContractSpecInputSchema.optional(),
  strategyParams: StrategyParamsSchema.optional(),
  costModel: CostModelSchema.optional(),
  purgeBars: z.number().int().min(0).max(100).default(10),
  embargoBars: z.number().int().min(0).max(100).default(10),
  walkForwardFolds: z.number().int().min(2).max(8).default(3),
  monteCarloPaths: z
    .number()
    .int()
    .min(MONTE_CARLO_DEFAULTS.minPaths)
    .max(MONTE_CARLO_DEFAULTS.maxPaths)
    .default(MONTE_CARLO_DEFAULTS.defaultPaths),
  monteCarloSeed: z.number().int().min(1).max(2_147_483_647).default(MONTE_CARLO_DEFAULTS.defaultSeed),
  monteCarloTimeoutMs: z.number().int().min(100).max(10_000).default(MONTE_CARLO_DEFAULTS.maxDurationMs),
  runSensitivity: z.boolean().default(true),
  runStressTests: z.boolean().default(true),
});

export const MonteCarloRunSchema = z.object({
  idempotencyKey: IdempotencyKeySchema,
  experimentId: z.string().min(3).max(128).optional(),
  tradeNetPnlsUsc: z.array(z.number().finite()).min(0).max(10_000).optional(),
  initialCapitalUsc: z.number().positive().max(100_000_000).default(100_000),
  paths: z
    .number()
    .int()
    .min(MONTE_CARLO_DEFAULTS.minPaths)
    .max(MONTE_CARLO_DEFAULTS.maxPaths)
    .default(MONTE_CARLO_DEFAULTS.defaultPaths),
  horizonTrades: z.number().int().min(5).max(MONTE_CARLO_DEFAULTS.maxHorizonTrades).optional(),
  seed: z.number().int().min(1).max(2_147_483_647).default(MONTE_CARLO_DEFAULTS.defaultSeed),
  timeoutMs: z.number().int().min(100).max(10_000).default(MONTE_CARLO_DEFAULTS.maxDurationMs),
});

export const CompareVersionsSchema = z.object({
  idempotencyKey: IdempotencyKeySchema,
  strategyId: z.string().min(2).max(64).default('STRAT-001'),
  timeframe: TimeframeSchema.default('M15'),
  initialBalanceUsc: z.number().positive().max(100_000_000).default(100_000),
  dataClassification: z.enum(['VERIFIED_MARKET_DATA', 'SYNTHETIC_TEST_DATA']).default('SYNTHETIC_TEST_DATA'),
  contractSpec: ContractSpecInputSchema.optional(),
  costModel: CostModelSchema.optional(),
  oldVersion: StrategyParamsSchema,
  newVersion: StrategyParamsSchema,
  purgeBars: z.number().int().min(0).max(100).default(10),
  embargoBars: z.number().int().min(0).max(100).default(10),
});

export const GenerateSyntheticDataSchema = z.object({
  timeframe: TimeframeSchema.default('M15'),
  barCount: z.number().int().min(100).max(2000).default(480),
  seed: z.number().int().min(1).max(2_147_483_647).default(20260415),
  basePrice: z.number().min(500).max(10000).default(2650),
});
