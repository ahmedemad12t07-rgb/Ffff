/**
 * EMP-012 – Strict Zod Validation Schemas & Payload Caps
 */
import { z } from 'zod';

export const XauusdSpecInputSchema = z.object({
  specId: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  brokerName: z.string().trim().min(2).max(120),
  accountType: z.enum(['CENT', 'STANDARD', 'UNKNOWN']),
  accountCurrency: z.enum(['USC', 'USD', 'EUR', 'UNKNOWN']),
  instrument: z.literal('XAUUSD').default('XAUUSD'),
  contractSizeOz: z.number().positive().finite().nullable(),
  tickSize: z.number().positive().finite().nullable(),
  tickValueAccount: z.number().positive().finite().nullable(),
  pipSize: z.number().positive().finite().nullable(),
  pipValuePerLotAccount: z.number().positive().finite().nullable(),
  centConversionFactor: z.number().positive().finite().nullable(),
  verifiedSource: z.string().trim().min(2).max(160),
  isVerified: z.boolean(),
});

export const DatasetPreviewImportSchema = z.object({
  name: z.string().trim().min(3).max(120),
  strategyId: z.string().trim().min(2).max(64),
  timeframe: z.enum(['M15', 'H1', 'H4']).default('M15'),
  dataScope: z.enum(['BACKTEST', 'DEMO']),
  accountCurrency: z.enum(['USC', 'USD', 'EUR']).default('USC'),
  initialEquity: z.number().positive().finite().max(1_000_000_000),
  specId: z.string().trim().min(3).max(64),
  format: z.enum(['JSON', 'CSV']).default('JSON'),
  rawContent: z.string().min(2).max(4_000_000).optional(),
  trades: z.array(z.record(z.string(), z.unknown())).max(10_000).optional(),
  candles: z.array(z.record(z.string(), z.unknown())).max(50_000).optional(),
  confirmImport: z.boolean().default(false),
  replaceExisting: z.boolean().default(false),
});

export const DatasetAnalysisRequestSchema = z.object({
  datasetId: z.string().trim().min(3).max(128).optional(),
  strategyId: z.string().trim().min(2).max(64).optional(),
  returns: z.array(z.number().finite()).max(50_000).optional(),
  equityCurve: z.array(z.number().finite()).max(50_000).optional(),
  initialEquity: z.number().positive().finite().optional(),
  confidenceLevel: z.number().min(0.8).max(0.999).default(0.95),
  riskFreeRatePerTrade: z.number().finite().default(0),
  marPerTrade: z.number().finite().default(0),
  costMultiplier: z.number().min(0).max(10).default(1),
});

export const MonteCarloRequestSchema = z.object({
  datasetId: z.string().trim().min(3).max(128).optional(),
  strategyId: z.string().trim().min(2).max(64).optional(),
  returns: z.array(z.number().finite()).min(1).max(20_000).optional(),
  mode: z
    .enum([
      'IID_BOOTSTRAP',
      'CIRCULAR_BLOCK_BOOTSTRAP',
      'STATIONARY_BLOCK_BOOTSTRAP',
      'PARAMETRIC_NORMAL',
      'PARAMETRIC_STUDENT_T',
    ])
    .default('IID_BOOTSTRAP'),
  iterations: z.number().int().min(100).max(25_000).default(2000),
  horizonTrades: z.number().int().min(5).max(5_000).default(250),
  seed: z.number().int().min(1).max(2_147_483_647).default(42012),
  initialCapital: z.number().positive().finite().default(10_000),
  blockLength: z.number().int().min(2).max(200).optional(),
  ruinThresholdsPct: z.array(z.number().min(1).max(100)).min(1).max(8).default([25, 30, 50, 100]),
  costMultiplier: z.number().min(0).max(10).default(1),
  studentTDf: z.number().int().min(3).max(100).default(5),
  slippageShockExtraPerTrade: z.number().min(0).max(10_000).default(0),
  runAsync: z.boolean().default(false),
});

export const VarCvarRequestSchema = z.object({
  datasetId: z.string().trim().min(3).max(128).optional(),
  returns: z.array(z.number().finite()).max(50_000).optional(),
  confidenceLevel: z.number().min(0.8).max(0.999).default(0.95),
  seed: z.number().int().min(1).max(2_147_483_647).default(42012),
  simulationIterations: z.number().int().min(200).max(10_000).default(2000),
  capitalBase: z.number().positive().finite().default(10_000),
});

export const OutOfSampleRequestSchema = z.object({
  datasetId: z.string().trim().min(3).max(128),
  inSampleRatio: z.number().min(0.4).max(0.9).default(0.7),
});

export const WalkForwardRequestSchema = z.object({
  datasetId: z.string().trim().min(3).max(128),
  mode: z.enum(['ROLLING', 'ANCHORED']).default('ROLLING'),
  folds: z.number().int().min(3).max(20).default(5),
  oosFraction: z.number().min(0.1).max(0.5).default(0.3),
});

export const RobustnessRequestSchema = z.object({
  datasetId: z.string().trim().min(3).max(128),
  removeTopCount: z.number().int().min(1).max(20).default(3),
  costMultipliers: z.array(z.number().min(0).max(10)).default([1, 1.5, 2, 3]),
  parameterGrid: z
    .array(
      z.object({
        paramLabel: z.string().min(1).max(80),
        expectancy: z.number().finite(),
        profitFactor: z.number().finite().nullable().optional(),
        maxDrawdownPct: z.number().finite().nullable().optional(),
      })
    )
    .max(200)
    .optional(),
});

export const GateSignOffSchema = z.object({
  gateId: z.string().regex(/^GATE-(0[1-9]|1[0-6])$/),
  datasetId: z.string().trim().min(3).max(128),
  decision: z.enum(['APPROVED', 'REJECTED']),
  decisionNote: z.string().trim().min(3).max(500),
});

export const EscalationRequestSchema = z.object({
  datasetId: z.string().trim().min(3).max(128),
  targetAuthority: z.enum(['MGR-003', 'MGR-004', 'CEO-001']),
  severity: z.enum(['WARNING', 'CRITICAL', 'BLOCKER']),
  reason: z.string().trim().min(5).max(500),
  evidenceSummary: z.record(z.string(), z.unknown()).optional(),
});

export const ReportGenerateSchema = z.object({
  datasetId: z.string().trim().min(3).max(128),
  reportType: z.enum([
    'EXECUTIVE_SUMMARY',
    'FULL_STATISTICAL_DOSSIER',
    'MONTE_CARLO_RUIN',
    'INDEPENDENT_RECALCULATION',
    'GATE_SUBMISSION',
  ]),
  title: z.string().trim().min(3).max(160).optional(),
  seed: z.number().int().min(1).max(2_147_483_647).default(42012),
});

export const GeminiExplainRequestSchema = z.object({
  datasetId: z.string().trim().min(3).max(128),
  focusTopic: z.string().trim().min(2).max(160).default('Full Quantitative Risk Summary'),
  language: z.enum(['ar', 'en']).default('en'),
});
