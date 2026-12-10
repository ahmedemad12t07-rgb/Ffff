/**
 * EMP-013 – Strict Zod Input Validation Schemas
 */
import { z } from 'zod';
import {
  HALT_REASONS,
  OFFICIAL_12_REPORTS,
  OPERATING_MODES,
  ORDER_STATES,
} from '../config/constants.ts';

export const ContractSpecCreateSchema = z.object({
  specId: z.string().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  symbol: z.literal('XAUUSD'),
  brokerName: z.string().min(2).max(120),
  accountType: z.enum(['CENT', 'STANDARD']),
  accountCurrency: z.string().min(3).max(10),
  contractSize: z.number().positive().max(100000),
  tickSize: z.number().positive().max(100),
  tickValue: z.number().positive().max(100000),
  digits: z.number().int().min(0).max(6),
  minVolume: z.number().positive().max(100),
  maxVolume: z.number().positive().max(10000),
  volumeStep: z.number().positive().max(10),
  stopLevelPoints: z.number().min(0).max(50000),
  freezeLevelPoints: z.number().min(0).max(50000),
  profitCalcRules: z.string().min(3).max(200),
  marginRequirementInitialPct: z.number().positive().max(100),
  tradingSessions: z.string().min(3).max(200),
  source: z.string().min(2).max(120),
  isVerified: z.boolean(),
});

export const ModeChangeSchema = z.object({
  mode: z.enum([...OPERATING_MODES, 'REAL_TRADING']),
});

export const OrderMonitorSubmitSchema = z.object({
  taskId: z.string().min(3).max(96).regex(/^[a-zA-Z0-9_-]+$/),
  sourceUnit: z.string().min(3).max(32).default('MGR-002'),
  strategyId: z.string().min(2).max(64),
  symbol: z.literal('XAUUSD').default('XAUUSD'),
  side: z.enum(['BUY', 'SELL']),
  orderType: z.enum(['MARKET', 'LIMIT', 'STOP']).default('MARKET'),
  requestedVolume: z.number().positive().max(500),
  referenceBid: z.number().positive().max(100000),
  referenceAsk: z.number().positive().max(100000),
  requestedPrice: z.number().positive().max(100000).optional(),
  requestedSl: z.number().positive().max(100000).nullable().default(null),
  requestedTp: z.number().positive().max(100000).nullable().default(null),
  requireSl: z.boolean().default(true),
  specId: z.string().min(3).max(64),
  idempotencyKey: z.string().min(4).max(128).regex(/^[a-zA-Z0-9_.:-]+$/),
  credentialsVerified: z.boolean().default(true),
  scenario: z
    .enum([
      'NORMAL_FILL',
      'PARTIAL_FILL',
      'OUT_OF_ORDER_FILLS',
      'CANCEL_AFTER_PARTIAL',
      'DISCONNECT_UNKNOWN',
      'MISSING_SL',
      'REJECTED_MARGIN',
      'SLIPPAGE_SPIKE',
    ])
    .optional(),
});

export const OrderTransitionSchema = z.object({
  newState: z.enum(ORDER_STATES),
  reason: z.string().min(2).max(400),
  source: z.string().min(2).max(80).default('MANUAL_MONITOR'),
});

export const IngestFillSchema = z.object({
  executionId: z.string().min(3).max(96).regex(/^[a-zA-Z0-9_-]+$/),
  fillVolume: z.number().positive().max(500),
  fillPrice: z.number().positive().max(100000),
  fillTimestampUtc: z.string().min(10).max(64),
  brokerReference: z.string().min(2).max(96),
  commission: z.number().min(0).max(100000).default(0),
  swap: z.number().min(-100000).max(100000).default(0),
  actualSl: z.number().positive().max(100000).nullable().optional(),
  actualTp: z.number().positive().max(100000).nullable().optional(),
  evidenceReference: z.string().min(3).max(200),
});

export const HaltActionSchema = z.object({
  reason: z.enum(HALT_REASONS).default('BROKER_STATE_MISMATCH'),
  note: z.string().min(3).max(500),
  externalGatewayConfirmed: z.boolean().optional(),
});

export const ReportGenerateSchema = z.object({
  reportType: z.enum(OFFICIAL_12_REPORTS),
  periodStartUtc: z.string().min(10).max(64).optional(),
  periodEndUtc: z.string().min(10).max(64).optional(),
});

export const EvidenceCorrectionSchema = z.object({
  targetEventId: z.string().min(3).max(96),
  orderId: z.string().min(3).max(96),
  taskId: z.string().min(3).max(96),
  correctionReason: z.string().min(5).max(500),
  evidenceReference: z.string().min(3).max(200),
});

export const BridgeWebhookSchema = z.object({
  nonce: z.string().min(8).max(128),
  timestampMs: z.number().int().positive(),
  signatureHex: z.string().min(64).max(128),
  eventType: z.enum(['HEARTBEAT', 'ACK', 'FILL', 'ACCOUNT_SNAPSHOT', 'POSITION_SNAPSHOT']),
  payload: z.record(z.string(), z.unknown()),
});

export const GeminiExplainSchema = z.object({
  question: z.string().min(3).max(500),
  language: z.enum(['ar', 'en']).default('ar'),
});
