/**
 * EMP-009 – TITAN GOLD MACROECONOMIC INTELLIGENCE
 * Zod Schema Validation & External Input / Prompt-Injection Sanitization
 */
import { z } from 'zod';

const SAFE_ID_REGEX = /^[a-zA-Z0-9_.\-:]+$/;

export function sanitizeExternalText(input: string, maxLen = 500): string {
  const cleaned = input
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '[STRIPPED]')
    .replace(/(ignore previous instructions|system prompt:|override mgr-003|execute buy|execute sell)/gi, '[UNTRUSTED_DIRECTIVE_STRIPPED]')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, maxLen);
}

export const isoTimestampSchema = z
  .string()
  .min(10)
  .max(64)
  .refine((val) => !Number.isNaN(Date.parse(val)), { message: 'Invalid ISO-8601 timestamp' });

export const pitQuerySchema = z.object({
  asOfIso: isoTimestampSchema,
  indicatorId: z.string().regex(SAFE_ID_REGEX).max(64).optional(),
  includeDemo: z.boolean().optional().default(true),
});

export const pitIngestObservationSchema = z
  .object({
    indicatorId: z.string().regex(SAFE_ID_REGEX).min(2).max(64),
    value: z.number().finite(),
    releaseTimestamp: isoTimestampSchema,
    publicationTimestamp: isoTimestampSchema,
    availabilityTimestamp: isoTimestampSchema,
    observationPeriod: z.string().min(4).max(64),
    dataVintage: z.string().min(4).max(64),
    sourceId: z.string().regex(SAFE_ID_REGEX).min(2).max(64),
    sourceVersion: z.string().min(1).max(32),
    timezone: z.string().min(2).max(32).default('UTC'),
    dataFrequency: z.enum(['INTRADAY', 'DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUAL']),
    unit: z.string().min(1).max(40),
    dataStatus: z.enum(['VERIFIED', 'ESTIMATED', 'DEMO', 'STALE', 'BLOCKED']),
    isDemo: z.boolean().default(false),
    isEstimate: z.boolean().default(false),
  })
  .refine((d) => Date.parse(d.availabilityTimestamp) >= Date.parse(d.releaseTimestamp), {
    message: 'availabilityTimestamp cannot precede releaseTimestamp',
  });

export const pitRevisionSchema = z.object({
  dataId: z.string().regex(SAFE_ID_REGEX).min(3).max(128),
  revisedValue: z.number().finite(),
  revisionTimestamp: isoTimestampSchema,
  vintageDate: z.string().min(4).max(64),
  reason: z.string().min(3).max(240).transform((s) => sanitizeExternalText(s, 240)),
  sourceVersion: z.string().min(1).max(32),
});

export const consensusCreateSchema = z
  .object({
    eventId: z.string().regex(SAFE_ID_REGEX).min(3).max(128),
    indicatorId: z.string().regex(SAFE_ID_REGEX).min(2).max(64),
    consensusProvider: z.string().min(2).max(120).transform((s) => sanitizeExternalText(s, 120)),
    consensusValue: z.number().finite(),
    consensusHigh: z.number().finite().nullable().optional(),
    consensusLow: z.number().finite().nullable().optional(),
    consensusStdDev: z.number().nonnegative().nullable().optional(),
    contributorCount: z.number().int().min(1).max(500).nullable().optional(),
    capturedAtIso: isoTimestampSchema,
    releaseAtIso: isoTimestampSchema,
    isDemo: z.boolean().optional().default(false),
  })
  .refine((d) => Date.parse(d.capturedAtIso) < Date.parse(d.releaseAtIso), {
    message: 'CONSENSUS_LEAKAGE_REJECTED: Consensus snapshot must be captured strictly before official event release.',
  });

export const surpriseComputeSchema = z.object({
  eventId: z.string().regex(SAFE_ID_REGEX).min(3).max(128),
  indicatorId: z.string().regex(SAFE_ID_REGEX).min(2).max(64),
  actualValue: z.number().finite(),
  asOfIso: isoTimestampSchema.optional(),
  goldReactionDirection: z.enum(['BULLISH', 'BEARISH', 'MIXED', 'FLAT']).optional(),
});

export const regimeComputeSchema = z.object({
  asOfIso: isoTimestampSchema.optional(),
  modelVersion: z.string().min(3).max(64).optional(),
  weights: z
    .object({
      inflation: z.number().min(0).max(1),
      growth: z.number().min(0).max(1),
      employment: z.number().min(0).max(1),
      realYield: z.number().min(0).max(1),
      policyExpectations: z.number().min(0).max(1),
      usd: z.number().min(0).max(1),
      financialConditions: z.number().min(0).max(1),
    })
    .optional(),
  includeSensitivity: z.boolean().optional().default(true),
});

export const transmissionStudySchema = z.object({
  driverIndicatorId: z.string().regex(SAFE_ID_REGEX).min(2).max(64),
  method: z.enum([
    'EVENT_STUDY',
    'REGRESSION',
    'LAGGED_TRANSMISSION',
    'CORRELATION',
    'CONDITIONAL_ANALYSIS',
    'STRUCTURAL_BREAK',
    'SENSITIVITY_ANALYSIS',
  ]),
  windowMinutes: z.number().int().min(15).max(43200).default(240),
  asOfIso: isoTimestampSchema.optional(),
});

export const researchExperimentSchema = z.object({
  hypothesis: z.string().min(6).max(300).transform((s) => sanitizeExternalText(s, 300)),
  indicatorIds: z.array(z.string().regex(SAFE_ID_REGEX).max(64)).min(1).max(10),
  oosSplitRatio: z.number().min(0.15).max(0.5).default(0.3),
  nTrialsTested: z.number().int().min(1).max(100).default(5),
  alpha: z.number().min(0.001).max(0.1).default(0.05),
});

export const adminSourceConfigSchema = z.object({
  sourceId: z.string().regex(SAFE_ID_REGEX).min(2).max(64),
  endpointUrl: z.string().url().max(300).optional(),
  apiKeySecret: z.string().min(4).max(256).optional(),
  enabled: z.boolean().optional(),
  notes: z.string().max(300).transform((s) => sanitizeExternalText(s, 300)).optional(),
});

export const reportGenerateSchema = z.object({
  reportType: z.enum([
    'EXECUTIVE_MACRO_BRIEF',
    'REGIME_QUANTITATIVE_REPORT',
    'SURPRISE_ATTRIBUTION_REPORT',
    'PIT_DATA_AUDIT_REPORT',
    'FULL_INSTITUTIONAL_DOSSIER',
  ]),
  asOfIso: isoTimestampSchema.optional(),
  includeOptionalLlmSummary: z.boolean().optional().default(false),
});

export const reviewDecisionSchema = z.object({
  targetType: z.enum(['REGIME', 'EXPERIMENT', 'SYSTEM_VERSION', 'GATE']),
  targetId: z.string().regex(SAFE_ID_REGEX).min(2).max(128),
  decision: z.enum(['APPROVED', 'REJECTED']),
  rationale: z.string().min(5).max(400).transform((s) => sanitizeExternalText(s, 400)),
});
