/**
 * EMP-011 – Demo Validation & Read-Only Bridge Adapter
 * Validates read-only account, symbol specification, tick values, positions, pending orders, and timestamps.
 * STRICTLY PROHIBITS order submission, order modification, or position closure.
 */
import { z } from 'zod';

export const ReadOnlyBridgeImportSchema = z.object({
  source: z.string().min(2).max(120),
  bridgeMode: z.literal('READ_ONLY'),
  timestampUtc: z.string().datetime(),
  account: z.object({
    balance: z.union([z.string(), z.number()]).transform(String),
    equity: z.union([z.string(), z.number()]).transform(String),
    usedMargin: z.union([z.string(), z.number()]).transform(String),
    freeMargin: z.union([z.string(), z.number()]).transform(String),
    currency: z.string().min(3).max(10),
    leverage: z.number().int().positive(),
    accountType: z.enum(['CENT', 'STANDARD', 'DEMO']),
    moneyScale: z.union([z.string(), z.number(), z.null()]).optional(),
    centConversionVerified: z.boolean().default(false),
    broker: z.string().min(2),
    platform: z.string().min(2),
  }),
  symbolSpec: z.object({
    symbol: z.string().min(3).max(20),
    contractSize: z.union([z.string(), z.number()]).transform(String),
    tickSize: z.union([z.string(), z.number()]).transform(String),
    tickValue: z.union([z.string(), z.number()]).transform(String),
    minVolume: z.union([z.string(), z.number()]).transform(String),
    maxVolume: z.union([z.string(), z.number()]).transform(String),
    volumeStep: z.union([z.string(), z.number()]).transform(String),
  }),
  openPositions: z
    .array(
      z.object({
        positionId: z.string().min(1),
        symbol: z.string().min(3),
        direction: z.enum(['BUY', 'SELL']),
        volumeLots: z.union([z.string(), z.number()]).transform(String),
        entryPrice: z.union([z.string(), z.number()]).transform(String),
        currentPrice: z.union([z.string(), z.number()]).transform(String),
        stopLoss: z.union([z.string(), z.number(), z.null()]).transform((v) => (v === null ? null : String(v))),
        takeProfit: z.union([z.string(), z.number(), z.null()]).optional().transform((v) => (v == null ? null : String(v))),
        floatingPnl: z.union([z.string(), z.number()]).transform(String),
        usedMargin: z.union([z.string(), z.number()]).transform(String),
      })
    )
    .default([]),
  pendingOrders: z
    .array(
      z.object({
        orderId: z.string().min(1),
        symbol: z.string().min(3),
        direction: z.enum(['BUY', 'SELL']),
        orderType: z.enum(['BUY_LIMIT', 'SELL_LIMIT', 'BUY_STOP', 'SELL_STOP']),
        volumeLots: z.union([z.string(), z.number()]).transform(String),
        entryPrice: z.union([z.string(), z.number()]).transform(String),
        stopLoss: z.union([z.string(), z.number(), z.null()]).transform((v) => (v === null ? null : String(v))),
      })
    )
    .default([]),
});

export type ReadOnlyBridgeImportPayload = z.infer<typeof ReadOnlyBridgeImportSchema>;

export function assertExecutionProhibited(operation: string): never {
  throw new Error(
    `EMP011_EXECUTION_PROHIBITED: Operation '${operation}' is strictly forbidden. EMP-011 is read-only and cannot open, modify, or close broker orders/positions.`
  );
}

export function validateReadOnlyImportPayload(raw: unknown): {
  valid: boolean;
  payload: ReadOnlyBridgeImportPayload | null;
  errors: string[];
} {
  // Reject any payload attempting to smuggle execution instructions
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (
      'executeOrder' in obj ||
      'closePosition' in obj ||
      'modifyOrder' in obj ||
      obj.bridgeMode === 'READ_WRITE' ||
      obj.bridgeMode === 'LIVE_EXECUTION'
    ) {
      return {
        valid: false,
        payload: null,
        errors: ['EMP011_EXECUTION_PROHIBITED: Write/execution bridge modes or order commands are strictly rejected.'],
      };
    }
  }

  const parsed = ReadOnlyBridgeImportSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      valid: false,
      payload: null,
      errors: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    };
  }

  return {
    valid: true,
    payload: parsed.data,
    errors: [],
  };
}
