import crypto from 'crypto';
import { addSystemEvent, appendAuditLog, db } from '../db.ts';
import { isOfflineBuildMode } from '../offlineMode.ts';
import {
  schedulePostgresSnapshotSync,
  syncTradingOperationToPostgres,
  syncTradingSessionToPostgres,
  syncTransactionToPostgres,
} from '../persistence/postgresStore.ts';
import { getRiskProfile } from './riskEngine.ts';
import {
  DEFAULT_MAX_AUTONOMOUS_SPREAD_USD,
  evaluateLiveQuoteForAutonomousTrade,
  fetchFreeLiveGoldQuote,
  getStoredLatestGoldQuote,
  isQuoteEligibleForMarkToMarket,
  type LiveGoldQuote,
} from './freeGoldFeedEngine.ts';
import {
  evaluateUnifiedPreExecutionGate,
  type UnifiedPreExecutionGateResult,
} from './preExecutionGate.ts';
import {
  evaluateAndPromoteEligibleShadowMinds,
  evaluateClosedTradeForMinds,
  getFastActiveWeightsSnapshot,
  recordLearningHookFailure,
  updateShadowWeightsBounded,
} from './mindShadowLearningEngine.ts';
import { runSpecialistEmp004 } from './marketIntelligenceEngine.ts';
import { ensureEmp011Database, getActiveEmergencyHalt } from '../../EMP_011/database/sqliteStore.ts';

export interface DemoAccountRow {
  id: string;
  label: string;
  account_type: string;
  broker_name: string | null;
  currency: string;
  balance: number;
  equity: number;
  used_margin: number;
  available_margin: number;
  margin_level: number | null;
  daily_pnl: number;
  current_drawdown: number;
  max_drawdown: number;
  connection_status: string;
  is_demo: number;
  updated_at: string;
}

export interface DemoPositionRow {
  id: string;
  account_id: string;
  user_id: string | null;
  symbol: string;
  direction: 'BUY' | 'SELL';
  lots: number;
  open_price: number;
  close_price: number | null;
  stop_loss: number | null;
  take_profit: number | null;
  unrealized_pnl: number | null;
  realized_pnl: number | null;
  commission: number | null;
  spread: number | null;
  margin_used: number | null;
  price_source: string | null;
  trading_session_id: string | null;
  notes: string | null;
  status: string;
  opened_at: string;
  closed_at: string | null;
}

export interface DemoOrderRow {
  id: string;
  account_id: string;
  opportunity_id: string | null;
  symbol: string;
  order_type: string;
  direction: string;
  lots: number;
  requested_price: number | null;
  filled_price: number | null;
  stop_loss: number | null;
  take_profit: number | null;
  price_source: string | null;
  status: string;
  created_by: string;
  created_at: string;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

export const TP_MAX_FAVORABLE_DEVIATION_USD = 1.5;
export const SL_MAX_UNCONFIRMED_SLIPPAGE_USD = 5.0;

export interface AutoClosedDemoTrade {
  id: string;
  direction: 'BUY' | 'SELL';
  lots: number;
  openPrice: number;
  closePrice: number;
  closeStatus: 'CLOSED_SL' | 'CLOSED_TP';
  realizedPnl: number;
  stopLoss: number | null;
  takeProfit: number | null;
}

function schedulePostCloseShadowLearning(input: {
  tradeId: string;
  direction: 'BUY' | 'SELL';
  openPrice: number;
  closePrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  realizedPnl: number;
  spreadAtEntryUsd?: number | null;
  closedReason: string;
  openedAt?: string | null;
  closedAt?: string | null;
}): void {
  setImmediate(() => {
    try {
      if (!db.open) return;
      const holdMinutes =
        input.openedAt && input.closedAt
          ? Math.max(1, Math.round((Date.parse(input.closedAt) - Date.parse(input.openedAt)) / 60_000))
          : 15;
      const defaultSl = input.direction === 'BUY' ? input.openPrice - 5 : input.openPrice + 5;
      const defaultTp = input.direction === 'BUY' ? input.openPrice + 10 : input.openPrice - 10;

      const basePayload = {
        tradeId: input.tradeId,
        direction: input.direction,
        entryPrice: input.openPrice,
        exitPrice: input.closePrice,
        stopLoss: input.stopLoss ?? defaultSl,
        takeProfit: input.takeProfit ?? defaultTp,
        netPnl: input.realizedPnl,
        spreadAtEntryUsd: input.spreadAtEntryUsd ?? 0.35,
        holdMinutes,
        closedReason: input.closedReason,
      };

      // 1. Evaluate ACTIVE version strictly in ACTIVE mode (monitoring & auto-rollback only)
      evaluateClosedTradeForMinds({
        ...basePayload,
        evaluationMode: 'ACTIVE',
      });

      // 2. Separately evaluate SHADOW candidate lineage in explicit SHADOW mode before bounded shadow updates
      const shadowOutcome = evaluateClosedTradeForMinds({
        ...basePayload,
        evaluationMode: 'SHADOW',
      });

      for (const ev of shadowOutcome.evaluations) {
        if (Math.abs(ev.netScore) >= 0.5) {
          updateShadowWeightsBounded(ev.mindId, {
            evaluationMode: 'SHADOW',
            sourceType: 'CLOSED_TRADE',
            sourceRefId: input.tradeId,
            idempotencyKey: `CLOSED-TRADE-${input.tradeId}-${ev.mindId}`,
            changeReason: `تحديث ظل تلقائي بعد إغلاق الصفقة ${input.tradeId} (${input.closedReason}, PnL: ${input.realizedPnl})`,
          });
        }
      }

      try {
        evaluateAndPromoteEligibleShadowMinds('AUTONOMOUS_PROMOTION_GATE');
      } catch (err) {
        recordLearningHookFailure('demoTradingEngine.evaluateAndPromoteEligibleShadowMinds', err);
      }
    } catch (err) {
      recordLearningHookFailure('demoTradingEngine.schedulePostCloseShadowLearning', err);
    }
  });
}

export function computeDefaultDemoSlTp(params: {
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  lots: number;
  contractSize: number;
  equity: number;
  maxRiskPerTradePct: number;
  spread?: number;
  atr14?: number | null;
  emp7WeightsOverride?: Record<string, number>;
}): {
  defaultStopLoss: number;
  defaultTakeProfit: number;
  slDistance: number;
  tpDistance: number;
} {
  const emp7 = params.emp7WeightsOverride ?? getFastActiveWeightsSnapshot().weightsByMind['EMP-007'] ?? {};
  const slAtrMultiplier = Number.isFinite(emp7.slAtrMultiplier)
    ? Math.min(2.6, Math.max(1.1, Number(emp7.slAtrMultiplier)))
    : 1.5;
  const tpRrRatio = Number.isFinite(emp7.tpRrRatio)
    ? Math.min(3.2, Math.max(1.4, Number(emp7.tpRrRatio)))
    : 2.0;

  let effectiveAtr =
    typeof params.atr14 === 'number' && Number.isFinite(params.atr14) && params.atr14 > 0
      ? params.atr14
      : null;
  if (effectiveAtr === null) {
    try {
      const m15 = runSpecialistEmp004('M15', undefined, { mode: 'LIVE' });
      if (typeof m15.atr14 === 'number' && Number.isFinite(m15.atr14) && m15.atr14 > 0) {
        effectiveAtr = m15.atr14;
      }
    } catch {
      effectiveAtr = null;
    }
  }
  if (effectiveAtr === null) {
    throw Object.assign(
      new Error('ATR_UNAVAILABLE: تعذر حساب وقف الخسارة/جني الأرباح التلقائي لعدم توفر قيمة ATR14 حقيقية على إطار M15. أدخل SL/TP يدوياً أو زامن بيانات السوق.'),
      { status: 400, code: 'ATR_UNAVAILABLE' }
    );
  }
  const atrAnchor = effectiveAtr;
  const nominalSlDistance = round2(Math.max(2.5, Math.min(18.0, atrAnchor * slAtrMultiplier)));
  const dollarPerPoint = Math.max(0.01, params.lots * params.contractSize);
  const maxRiskUsd = Math.max(25, params.equity * (Math.max(0.1, params.maxRiskPerTradePct) / 100));
  const minSafeDistance = Math.max(2.5, round2((params.spread ?? 0.35) * 5));

  let slDistance = nominalSlDistance;
  if (dollarPerPoint * nominalSlDistance > maxRiskUsd) {
    slDistance = Math.min(nominalSlDistance, Math.max(minSafeDistance, round2(maxRiskUsd / dollarPerPoint)));
  }
  const tpDistance = round2(slDistance * tpRrRatio);

  if (params.direction === 'BUY') {
    return {
      defaultStopLoss: round2(Math.max(0.01, params.entryPrice - slDistance)),
      defaultTakeProfit: round2(params.entryPrice + tpDistance),
      slDistance,
      tpDistance,
    };
  }
  return {
    defaultStopLoss: round2(params.entryPrice + slDistance),
    defaultTakeProfit: round2(Math.max(0.01, params.entryPrice - tpDistance)),
    slDistance,
    tpDistance,
  };
}

function toNullablePositiveSpec(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function getBrokerParameters() {
  const profile = getRiskProfile();
  const contractSize = toNullablePositiveSpec(profile.broker_contract_size);
  const tickSize = toNullablePositiveSpec(profile.broker_tick_size);
  const tickValue = toNullablePositiveSpec(profile.broker_tick_value);
  const leverage = toNullablePositiveSpec(profile.broker_leverage);
  const minLot = toNullablePositiveSpec(profile.broker_min_lot);
  const lotStep = toNullablePositiveSpec(profile.broker_lot_step);
  const maxLot = toNullablePositiveSpec(profile.broker_max_lot);
  const missingBrokerSpecs: string[] = [];
  if (contractSize === null) missingBrokerSpecs.push('broker_contract_size');
  if (tickSize === null) missingBrokerSpecs.push('broker_tick_size');
  if (tickValue === null) missingBrokerSpecs.push('broker_tick_value');
  if (leverage === null) missingBrokerSpecs.push('broker_leverage');
  if (minLot === null) missingBrokerSpecs.push('broker_min_lot');
  if (lotStep === null) missingBrokerSpecs.push('broker_lot_step');
  if (maxLot === null) missingBrokerSpecs.push('broker_max_lot');
  return {
    profile,
    contractSize,
    tickSize,
    tickValue,
    leverage,
    minLot,
    lotStep,
    maxLot,
    missingBrokerSpecs,
    maxOpenLots: Number(profile.max_open_lots || 5),
    maxRiskPerTradePct: Number(profile.max_risk_per_trade_pct || 2),
    minMarginLevelPct: Number(profile.min_margin_level_pct || 100),
  };
}

export function ensureDemoAccountReady(initialBalance = 10000): DemoAccountRow {
  const now = new Date().toISOString();
  const row = db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as DemoAccountRow | undefined;

  if (!row || row.connection_status === 'NOT_CONNECTED' || row.balance === null || row.balance === undefined) {
    const startBal = round2(Math.max(100, initialBalance));
    db.prepare(
      `INSERT INTO accounts (
         id, label, account_type, broker_name, currency, balance, equity,
         used_margin, available_margin, margin_level, daily_pnl, current_drawdown, max_drawdown,
         connection_status, is_demo, updated_at
       ) VALUES (
         'ACC-PRIMARY',
         'حساب تداول تجريبي واقعي (XAUUSD · Live Feed)',
         'DEMO_LIVE_FEED',
         'SUPREME GOLD DEMO DESK (Deriv / Yahoo+Biquote)',
         'USD',
         ?, ?, 0, ?, NULL, 0, 0, 0,
         'DEMO_ACTIVE', 1, ?
       )
       ON CONFLICT(id) DO UPDATE SET
         label = excluded.label,
         account_type = excluded.account_type,
         broker_name = excluded.broker_name,
         currency = excluded.currency,
         balance = excluded.balance,
         equity = excluded.equity,
         used_margin = 0,
         available_margin = excluded.available_margin,
         margin_level = NULL,
         daily_pnl = 0,
         current_drawdown = 0,
         connection_status = 'DEMO_ACTIVE',
         is_demo = 1,
         updated_at = excluded.updated_at`
    ).run(startBal, startBal, startBal, now);
  }

  return db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as DemoAccountRow;
}

const NON_TRADING_ROLES = new Set([
  'VIEWER',
  'VIEWER_TEST',
  'CONSUMER',
  'EMP_005',
  'EMP-005',
  'ROLE-EMP-005',
]);

function assertDemoTradingAuthority(roleId: string, actionLabel: string): void {
  const normalized = String(roleId || '').trim().toUpperCase();
  if (NON_TRADING_ROLES.has(normalized)) {
    const isEmp005 = normalized.includes('EMP') && normalized.includes('005');
    throw Object.assign(
      new Error(
        isEmp005
          ? `محظور دستورياً: EMP-005 لا يملك صلاحية تنفيذ أو تعديل صفقات الوسيط أو الحساب (${actionLabel}).`
          : `دور ${normalized} للعرض فقط ولا يملك صلاحية ${actionLabel}.`
      ),
      {
        status: 403,
        code: isEmp005 ? 'EMP005_NO_TRADING_AUTHORITY' : 'READ_ONLY_ROLE_FORBIDDEN',
      }
    );
  }
}

export function initOrResetDemoAccount(
  balance: number,
  actorId: string,
  actorRole: string
): DemoAccountRow {
  assertDemoTradingAuthority(actorRole, 'تعديل الحساب التجريبي');
  const cleanBalance = Number(balance);
  if (!Number.isFinite(cleanBalance) || cleanBalance < 100 || cleanBalance > 10_000_000) {
    throw Object.assign(new Error('رصيد الحساب التجريبي يجب أن يكون بين 100 و 10,000,000 دولار.'), { status: 400 });
  }

  const openCount = db.prepare(`SELECT COUNT(*) as cnt FROM positions WHERE status = 'OPEN'`).get() as { cnt: number };
  if (openCount.cnt > 0) {
    throw Object.assign(
      new Error(`لا يمكن إعادة ضبط الرصيد مع وجود ${openCount.cnt} صفقات مفتوحة. أغلق الصفقات المفتوحة أولاً.`),
      { status: 409 }
    );
  }

  const now = new Date().toISOString();
  const rounded = round2(cleanBalance);
  db.prepare(
    `INSERT INTO accounts (
       id, label, account_type, broker_name, currency, balance, equity,
       used_margin, available_margin, margin_level, daily_pnl, current_drawdown, max_drawdown,
       connection_status, is_demo, updated_at
     ) VALUES (
       'ACC-PRIMARY',
       'حساب تداول تجريبي واقعي (XAUUSD · Live Feed)',
       'DEMO_LIVE_FEED',
       'SUPREME GOLD DEMO DESK (Deriv / Yahoo+Biquote)',
       'USD',
       ?, ?, 0, ?, NULL, 0, 0, 0,
       'DEMO_ACTIVE', 1, ?
     )
     ON CONFLICT(id) DO UPDATE SET
       label = excluded.label,
       account_type = excluded.account_type,
       broker_name = excluded.broker_name,
       currency = excluded.currency,
       balance = excluded.balance,
       equity = excluded.equity,
       used_margin = 0,
       available_margin = excluded.available_margin,
       margin_level = NULL,
       daily_pnl = 0,
       current_drawdown = 0,
       max_drawdown = 0,
       connection_status = 'DEMO_ACTIVE',
       is_demo = 1,
       updated_at = excluded.updated_at`
  ).run(rounded, rounded, rounded, now);

  appendAuditLog(actorId, actorRole, 'DEMO_ACCOUNT_INITIALIZED', 'accounts', 'ACC-PRIMARY', {
    balance: rounded,
    mode: 'DEMO_LIVE_FEED',
  });

  schedulePostgresSnapshotSync(db);
  return db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as DemoAccountRow;
}

function calcFloatingPnl(direction: 'BUY' | 'SELL', openPrice: number, quote: LiveGoldQuote, lots: number, contractSize: number): {
  markPrice: number;
  pnl: number;
} {
  const markPrice = direction === 'BUY' ? quote.bid : quote.ask;
  const diff = direction === 'BUY' ? markPrice - openPrice : openPrice - markPrice;
  return {
    markPrice,
    pnl: round2(diff * lots * contractSize),
  };
}

function recordCloseIntoOpenTradingSession(params: {
  position: DemoPositionRow;
  exitPrice: number;
  realizedPnl: number;
  closeStatus: string;
  priceSource: string;
  actorId: string;
  actorEmail: string;
  actorRole: string;
  now: string;
}): void {
  const targetUserId = params.position.user_id || params.actorId;
  const session = params.position.trading_session_id
    ? (db
        .prepare(`SELECT * FROM trading_sessions WHERE id = ? AND status = 'OPEN'`)
        .get(params.position.trading_session_id) as
        | {
            id: string;
            user_id: string;
            user_email: string;
            account_ref: string;
            symbol: string;
            mode: string;
            opening_balance: number;
            current_balance: number;
            closing_balance: number | null;
            realized_pnl: number;
            operations_count: number;
            status: 'OPEN' | 'CLOSED';
            opened_at: string;
            closed_at: string | null;
            notes: string | null;
            closing_report_id: string | null;
            updated_at: string;
          }
        | undefined)
    : (db
        .prepare(`SELECT * FROM trading_sessions WHERE user_id = ? AND status = 'OPEN' ORDER BY opened_at DESC LIMIT 1`)
        .get(targetUserId) as
        | {
            id: string;
            user_id: string;
            user_email: string;
            account_ref: string;
            symbol: string;
            mode: string;
            opening_balance: number;
            current_balance: number;
            closing_balance: number | null;
            realized_pnl: number;
            operations_count: number;
            status: 'OPEN' | 'CLOSED';
            opened_at: string;
            closed_at: string | null;
            notes: string | null;
            closing_report_id: string | null;
            updated_at: string;
          }
        | undefined);

  if (!session) return;

  const opId = `TOP-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const nextRealizedPnl = round2(session.realized_pnl + params.realizedPnl);
  const nextBalance = round2(session.opening_balance + nextRealizedPnl);
  const nextCount = session.operations_count + 1;
  const note = `إغلاق صفقة تجريبية (${params.position.id} · ${params.closeStatus}) · ${params.priceSource}`;

  db.prepare(
    `INSERT INTO trading_session_operations (
       id, session_id, user_id, side, symbol, volume, entry_price, exit_price, pnl, balance_after, notes, status, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RECORDED', ?)`
  ).run(
    opId,
    session.id,
    targetUserId,
    params.position.direction,
    params.position.symbol,
    params.position.lots,
    params.position.open_price,
    params.exitPrice,
    params.realizedPnl,
    nextBalance,
    note,
    params.now
  );

  db.prepare(
    `UPDATE trading_sessions SET current_balance = ?, realized_pnl = ?, operations_count = ?, updated_at = ? WHERE id = ?`
  ).run(nextBalance, nextRealizedPnl, nextCount, params.now, session.id);

  const txId = `TX-DEMO-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const txPayload = JSON.stringify({
    sessionId: session.id,
    positionId: params.position.id,
    operationId: opId,
    direction: params.position.direction,
    lots: params.position.lots,
    openPrice: params.position.open_price,
    closePrice: params.exitPrice,
    realizedPnl: params.realizedPnl,
    balanceAfter: nextBalance,
    priceSource: params.priceSource,
  });

  db.prepare(
    `INSERT INTO institution_transactions (
       id, user_id, user_email, user_role, tx_type, symbol, title, summary, payload_json, status, page_context, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'DEMO_TRADE_CLOSED', 'XAUUSD', ?, ?, ?, 'RECORDED', 'trading-sessions', ?, ?)`
  ).run(
    txId,
    params.actorId,
    params.actorEmail,
    params.actorRole,
    `إغلاق صفقة تجريبية ${params.position.direction} (${params.position.lots} Lots)`,
    `الدخول: $${params.position.open_price} -> الإغلاق: $${params.exitPrice} · PnL: ${params.realizedPnl >= 0 ? '+' : ''}$${params.realizedPnl}`,
    txPayload,
    params.now,
    params.now
  );

  void syncTradingOperationToPostgres({
    id: opId,
    session_id: session.id,
    user_id: targetUserId,
    side: params.position.direction,
    symbol: params.position.symbol,
    volume: params.position.lots,
    entry_price: params.position.open_price,
    exit_price: params.exitPrice,
    pnl: params.realizedPnl,
    balance_after: nextBalance,
    notes: note,
    status: 'RECORDED',
    created_at: params.now,
  });

  void syncTradingSessionToPostgres({
    ...session,
    current_balance: nextBalance,
    realized_pnl: nextRealizedPnl,
    operations_count: nextCount,
    updated_at: params.now,
  });

  void syncTransactionToPostgres({
    id: txId,
    user_id: params.actorId,
    user_email: params.actorEmail,
    user_role: params.actorRole,
    tx_type: 'DEMO_TRADE_CLOSED',
    symbol: 'XAUUSD',
    title: `إغلاق صفقة تجريبية ${params.position.direction} (${params.position.lots} Lots)`,
    summary: `الدخول: $${params.position.open_price} -> الإغلاق: $${params.exitPrice} · PnL: ${params.realizedPnl >= 0 ? '+' : ''}$${params.realizedPnl}`,
    payload_json: txPayload,
    status: 'RECORDED',
    page_context: 'trading-sessions',
    created_at: params.now,
    updated_at: params.now,
  });
}

function finalizePositionCloseInTx(params: {
  position: DemoPositionRow;
  closePrice: number;
  closeStatus: 'CLOSED' | 'CLOSED_SL' | 'CLOSED_TP';
  priceSource?: string;
  actorId: string;
  actorEmail: string;
  actorRole: string;
  notes?: string;
}): {
  position: DemoPositionRow;
  closingOrder: DemoOrderRow;
  account: DemoAccountRow;
} {
  const { contractSize } = getBrokerParameters();
  if (contractSize === null) {
    throw Object.assign(
      new Error('REQUEST_MORE_DATA: حجم العقد (broker_contract_size) مفقود — لا يمكن احتساب الربح/الخسارة المحققة بقيمة افتراضية.'),
      { status: 400, code: 'REQUEST_MORE_DATA', missingSpecs: ['broker_contract_size'] }
    );
  }
  const now = new Date().toISOString();
  const effectivePriceSource = params.priceSource || params.position.price_source || 'Deriv WS / Yahoo+Biquote';
  const diff =
    params.position.direction === 'BUY'
      ? params.closePrice - params.position.open_price
      : params.position.open_price - params.closePrice;
  const realizedPnl = round2(diff * params.position.lots * contractSize);

  const account = ensureDemoAccountReady();
  const nextBalance = round2(Math.max(0, account.balance + realizedPnl));

  db.prepare(
    `UPDATE positions
     SET status = ?,
         close_price = ?,
         realized_pnl = ?,
         unrealized_pnl = 0,
         closed_at = ?,
         notes = COALESCE(?, notes)
     WHERE id = ?`
  ).run(params.closeStatus, params.closePrice, realizedPnl, now, params.notes ?? null, params.position.id);

  const closingDirection = params.position.direction === 'BUY' ? 'SELL' : 'BUY';
  const orderId = `ORD-CLOSE-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  db.prepare(
    `INSERT INTO orders (
       id, account_id, opportunity_id, symbol, order_type, direction, lots,
       requested_price, filled_price, stop_loss, take_profit, price_source, status, created_by, created_at
     ) VALUES (?, ?, NULL, 'XAUUSD', 'MARKET_CLOSE', ?, ?, ?, ?, NULL, NULL, ?, 'FILLED', ?, ?)`
  ).run(
    orderId,
    params.position.account_id,
    closingDirection,
    params.position.lots,
    params.closePrice,
    params.closePrice,
    effectivePriceSource,
    params.actorId,
    now
  );

  const execId = `EXE-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  db.prepare(
    `INSERT INTO execution_reports (id, order_id, executed_price, slippage, commission, status, notes, created_at)
     VALUES (?, ?, ?, 0, 0, 'FILLED_DEMO_LIVE', ?, ?)`
  ).run(
    execId,
    orderId,
    params.closePrice,
    `إغلاق ${params.position.id} (${params.closeStatus}) | ${effectivePriceSource} | PnL: ${realizedPnl >= 0 ? '+' : ''}$${realizedPnl}`,
    now
  );

  db.prepare(`UPDATE accounts SET balance = ?, updated_at = ? WHERE id = 'ACC-PRIMARY'`).run(nextBalance, now);

  recordCloseIntoOpenTradingSession({
    position: params.position,
    exitPrice: params.closePrice,
    realizedPnl,
    closeStatus: params.closeStatus,
    priceSource: effectivePriceSource,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    now,
  });

  const closedPosition = db.prepare(`SELECT * FROM positions WHERE id = ?`).get(params.position.id) as DemoPositionRow;
  const closingOrder = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) as DemoOrderRow;
  const updatedAccount = db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as DemoAccountRow;

  return {
    position: closedPosition,
    closingOrder,
    account: updatedAccount,
  };
}

function resolvePositionActor(
  positionUserId: string | null,
  fallbackActorId: string,
  fallbackEmail: string,
  fallbackRole: string
): { actorId: string; actorEmail: string; actorRole: string } {
  if (positionUserId && fallbackActorId === 'SYSTEM') {
    const userRow = db
      .prepare(`SELECT id, email, role_id FROM users WHERE id = ?`)
      .get(positionUserId) as { id: string; email: string; role_id: string } | undefined;
    if (userRow) {
      return {
        actorId: userRow.id,
        actorEmail: userRow.email,
        actorRole: userRow.role_id,
      };
    }
  }
  return {
    actorId: positionUserId || fallbackActorId,
    actorEmail: fallbackEmail,
    actorRole: fallbackRole,
  };
}

/**
 * Recomputes floating Unrealized PnL, Equity, Margin, Drawdown, and auto-triggers SL/TP
 * against a live, sanity-verified XAU/USD Bid/Ask price.
 */
export function resolveSlTpAutoClosePrice(params: {
  direction: 'BUY' | 'SELL';
  triggerType: 'TP' | 'SL';
  targetPrice: number;
  marketPrice: number;
  dualSourceConfirmed?: boolean;
}): number {
  const target = round2(params.targetPrice);
  const market = round2(params.marketPrice);

  if (params.triggerType === 'TP') {
    const favorableDiff =
      params.direction === 'BUY' ? Math.max(0, market - target) : Math.max(0, target - market);
    return favorableDiff <= TP_MAX_FAVORABLE_DEVIATION_USD ? market : target;
  }

  const slippage =
    params.direction === 'BUY' ? Math.max(0, target - market) : Math.max(0, market - target);
  if (slippage <= SL_MAX_UNCONFIRMED_SLIPPAGE_USD || params.dualSourceConfirmed) {
    return market;
  }
  return params.direction === 'BUY'
    ? round2(Math.max(0.01, target - SL_MAX_UNCONFIRMED_SLIPPAGE_USD))
    : round2(target + SL_MAX_UNCONFIRMED_SLIPPAGE_USD);
}

export function markToMarketOpenPositions(
  quote: LiveGoldQuote,
  actorId = 'SYSTEM',
  actorEmail = 'system@supremegold.local',
  actorRole = 'SYSTEM'
): {
  account: DemoAccountRow;
  autoClosedIds: string[];
  autoClosedTrades: AutoClosedDemoTrade[];
} {
  const currentAccount = ensureDemoAccountReady();
  const eligibility = isQuoteEligibleForMarkToMarket(quote);
  if (!eligibility.eligible) {
    return {
      account: currentAccount,
      autoClosedIds: [],
      autoClosedTrades: [],
    };
  }

  const { contractSize } = getBrokerParameters();
  if (contractSize === null) {
    return {
      account: currentAccount,
      autoClosedIds: [],
      autoClosedTrades: [],
    };
  }
  const autoClosedIds: string[] = [];
  const autoClosedTrades: AutoClosedDemoTrade[] = [];
  const autoClosedEvents: Array<{
    actorId: string;
    actorRole: string;
    priceSource: string;
    openedAt: string;
    closedAt: string | null;
    spreadAtEntryUsd: number | null;
    trade: AutoClosedDemoTrade;
  }> = [];

  const tx = db.transaction(() => {
    const openPositions = db
      .prepare(`SELECT * FROM positions WHERE account_id = 'ACC-PRIMARY' AND status = 'OPEN' ORDER BY opened_at ASC`)
      .all() as DemoPositionRow[];

    for (const pos of openPositions) {
      let triggerClose: { closePrice: number; closeStatus: 'CLOSED_SL' | 'CLOSED_TP'; note: string } | null = null;

      if (pos.direction === 'BUY') {
        if (pos.stop_loss !== null && quote.bid <= pos.stop_loss) {
          const closePrice = resolveSlTpAutoClosePrice({
            direction: 'BUY',
            triggerType: 'SL',
            targetPrice: pos.stop_loss,
            marketPrice: quote.bid,
            dualSourceConfirmed: quote.dualSourceConfirmed,
          });
          triggerClose = {
            closePrice,
            closeStatus: 'CLOSED_SL',
            note: `تفعيل وقف الخسارة تلقائياً عند $${closePrice} (Bid $${quote.bid})`,
          };
        } else if (pos.take_profit !== null && quote.bid >= pos.take_profit) {
          const closePrice = resolveSlTpAutoClosePrice({
            direction: 'BUY',
            triggerType: 'TP',
            targetPrice: pos.take_profit,
            marketPrice: quote.bid,
            dualSourceConfirmed: quote.dualSourceConfirmed,
          });
          triggerClose = {
            closePrice,
            closeStatus: 'CLOSED_TP',
            note: `تفعيل جني الأرباح تلقائياً عند $${closePrice} (Bid $${quote.bid})`,
          };
        }
      } else {
        if (pos.stop_loss !== null && quote.ask >= pos.stop_loss) {
          const closePrice = resolveSlTpAutoClosePrice({
            direction: 'SELL',
            triggerType: 'SL',
            targetPrice: pos.stop_loss,
            marketPrice: quote.ask,
            dualSourceConfirmed: quote.dualSourceConfirmed,
          });
          triggerClose = {
            closePrice,
            closeStatus: 'CLOSED_SL',
            note: `تفعيل وقف الخسارة تلقائياً عند $${closePrice} (Ask $${quote.ask})`,
          };
        } else if (pos.take_profit !== null && quote.ask <= pos.take_profit) {
          const closePrice = resolveSlTpAutoClosePrice({
            direction: 'SELL',
            triggerType: 'TP',
            targetPrice: pos.take_profit,
            marketPrice: quote.ask,
            dualSourceConfirmed: quote.dualSourceConfirmed,
          });
          triggerClose = {
            closePrice,
            closeStatus: 'CLOSED_TP',
            note: `تفعيل جني الأرباح تلقائياً عند $${closePrice} (Ask $${quote.ask})`,
          };
        }
      }

      if (triggerClose) {
        const resolvedActor = resolvePositionActor(pos.user_id, actorId, actorEmail, actorRole);
        const closed = finalizePositionCloseInTx({
          position: pos,
          closePrice: triggerClose.closePrice,
          closeStatus: triggerClose.closeStatus,
          priceSource: quote.dataSource,
          actorId: resolvedActor.actorId,
          actorEmail: resolvedActor.actorEmail,
          actorRole: resolvedActor.actorRole,
          notes: triggerClose.note,
        });
        const tradeSummary: AutoClosedDemoTrade = {
          id: pos.id,
          direction: pos.direction,
          lots: pos.lots,
          openPrice: pos.open_price,
          closePrice: triggerClose.closePrice,
          closeStatus: triggerClose.closeStatus,
          realizedPnl: Number(closed.position.realized_pnl ?? 0),
          stopLoss: pos.stop_loss,
          takeProfit: pos.take_profit,
        };
        autoClosedIds.push(pos.id);
        autoClosedTrades.push(tradeSummary);
        autoClosedEvents.push({
          actorId: resolvedActor.actorId,
          actorRole: resolvedActor.actorRole,
          priceSource: quote.dataSource,
          openedAt: pos.opened_at,
          closedAt: closed.position.closed_at,
          spreadAtEntryUsd: pos.spread,
          trade: tradeSummary,
        });
        continue;
      }

      const { pnl } = calcFloatingPnl(pos.direction, pos.open_price, quote, pos.lots, contractSize);
      db.prepare(`UPDATE positions SET unrealized_pnl = ? WHERE id = ?`).run(pnl, pos.id);
    }

    const remainingOpen = db
      .prepare(`SELECT * FROM positions WHERE account_id = 'ACC-PRIMARY' AND status = 'OPEN'`)
      .all() as DemoPositionRow[];

    const account = db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as DemoAccountRow;
    if (account.balance === null || account.balance === undefined || !Number.isFinite(Number(account.balance))) {
      throw Object.assign(
        new Error('REQUEST_MORE_DATA: رصيد الحساب (balance) مفقود — تم منع افتراض 10000.'),
        { status: 400, code: 'REQUEST_MORE_DATA', missingFields: ['balance'] }
      );
    }
    const balance = Number(account.balance);
    const totalFloating = round2(remainingOpen.reduce((sum, p) => sum + Number(p.unrealized_pnl || 0), 0));
    const totalUsedMargin = round2(remainingOpen.reduce((sum, p) => sum + Number(p.margin_used || 0), 0));
    const equity = round2(balance + totalFloating);
    const availableMargin = round2(Math.max(0, equity - totalUsedMargin));
    const marginLevel = totalUsedMargin > 0 ? round2((equity / totalUsedMargin) * 100) : null;

    const todayPrefix = new Date().toISOString().slice(0, 10);
    const closedTodayRow = db
      .prepare(
        `SELECT COALESCE(SUM(realized_pnl), 0) as total
         FROM positions
         WHERE account_id = 'ACC-PRIMARY' AND status != 'OPEN' AND closed_at LIKE ?`
      )
      .get(`${todayPrefix}%`) as { total: number };
    const dailyPnl = round2((closedTodayRow?.total || 0) + totalFloating);
    const currentDrawdown = balance > 0 && equity < balance ? round2(((balance - equity) / balance) * 100) : 0;
    const maxDrawdown = round2(Math.max(Number(account.max_drawdown || 0), currentDrawdown));
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE accounts
       SET equity = ?,
           used_margin = ?,
           available_margin = ?,
           margin_level = ?,
           daily_pnl = ?,
           current_drawdown = ?,
           max_drawdown = ?,
           updated_at = ?
       WHERE id = 'ACC-PRIMARY'`
    ).run(equity, totalUsedMargin, availableMargin, marginLevel, dailyPnl, currentDrawdown, maxDrawdown, now);
  });

  tx();

  const updatedAccount = db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as DemoAccountRow;

  if (autoClosedEvents.length > 0) {
    for (const evt of autoClosedEvents) {
      const t = evt.trade;
      const isTp = t.closeStatus === 'CLOSED_TP';
      appendAuditLog(
        evt.actorId,
        evt.actorRole,
        isTp ? 'DEMO_TRADE_AUTO_CLOSED_TP' : 'DEMO_TRADE_AUTO_CLOSED_SL',
        'positions',
        t.id,
        {
          direction: t.direction,
          lots: t.lots,
          openPrice: t.openPrice,
          closePrice: t.closePrice,
          stopLoss: t.stopLoss,
          takeProfit: t.takeProfit,
          realizedPnl: t.realizedPnl,
          newBalance: updatedAccount.balance,
          priceSource: evt.priceSource,
        }
      );

      addSystemEvent(
        'DEMO_TRADING',
        isTp ? 'INFO' : 'WARNING',
        isTp
          ? `إغلاق تلقائي بجني الأرباح (TP) لصفقة ${t.direction}`
          : `إغلاق تلقائي بوقف الخسارة (SL) لصفقة ${t.direction}`,
        `${t.lots} Lots | دخول: $${t.openPrice} -> إغلاق: $${t.closePrice} | PnL: ${t.realizedPnl >= 0 ? '+' : ''}$${t.realizedPnl} | الرصيد: $${updatedAccount.balance}`,
        evt.actorId
      );
      schedulePostCloseShadowLearning({
        tradeId: t.id,
        direction: t.direction,
        openPrice: t.openPrice,
        closePrice: t.closePrice,
        stopLoss: t.stopLoss,
        takeProfit: t.takeProfit,
        realizedPnl: t.realizedPnl,
        spreadAtEntryUsd: evt.spreadAtEntryUsd,
        closedReason: t.closeStatus === 'CLOSED_TP' ? 'TP' : 'SL',
        openedAt: evt.openedAt,
        closedAt: evt.closedAt,
      });
    }
    schedulePostgresSnapshotSync(db);
  }

  return {
    account: updatedAccount,
    autoClosedIds,
    autoClosedTrades,
  };
}

export async function getDemoTradingState(
  actorId: string,
  actorEmail: string,
  actorRole: string,
  forceRefreshQuote = false
): Promise<{
  quote: LiveGoldQuote | null;
  quoteError: string | null;
  account: DemoAccountRow;
  riskProfile: ReturnType<typeof getRiskProfile>;
  openPositions: DemoPositionRow[];
  closedPositions: DemoPositionRow[];
  recentOrders: DemoOrderRow[];
  autoClosedIds: string[];
  autoClosedTrades: AutoClosedDemoTrade[];
}> {
  let quote: LiveGoldQuote | null = null;
  let quoteError: string | null = null;
  let autoClosedIds: string[] = [];
  let autoClosedTrades: AutoClosedDemoTrade[] = [];

  try {
    quote = await fetchFreeLiveGoldQuote(forceRefreshQuote);
    const marked = markToMarketOpenPositions(quote, actorId, actorEmail, actorRole);
    autoClosedIds = marked.autoClosedIds;
    autoClosedTrades = marked.autoClosedTrades;
  } catch (err) {
    quoteError = err instanceof Error ? err.message : 'تعذر تحديث السعر اللحظي لزوج XAUUSD';
    quote = getStoredLatestGoldQuote();
    ensureDemoAccountReady();
  }

  const account = ensureDemoAccountReady();
  const riskProfile = getRiskProfile();
  const openPositions = db
    .prepare(`SELECT * FROM positions WHERE account_id = 'ACC-PRIMARY' AND status = 'OPEN' ORDER BY opened_at DESC`)
    .all() as DemoPositionRow[];
  const closedPositions = db
    .prepare(`SELECT * FROM positions WHERE account_id = 'ACC-PRIMARY' AND status != 'OPEN' ORDER BY closed_at DESC, opened_at DESC LIMIT 50`)
    .all() as DemoPositionRow[];
  const recentOrders = db
    .prepare(`SELECT * FROM orders WHERE account_id = 'ACC-PRIMARY' ORDER BY created_at DESC LIMIT 50`)
    .all() as DemoOrderRow[];

  return {
    quote,
    quoteError,
    account,
    riskProfile,
    openPositions,
    closedPositions,
    recentOrders,
    autoClosedIds,
    autoClosedTrades,
  };
}

export async function openDemoTrade(params: {
  userId: string;
  userEmail: string;
  userRole: string;
  direction: 'BUY' | 'SELL';
  lots: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  tradingSessionId?: string | null;
  notes?: string;
  autonomousMode?: boolean;
  maxSpreadUsd?: number;
  nowMs?: number;
  prefetchedQuote?: LiveGoldQuote;
  preEvaluatedGate?: UnifiedPreExecutionGateResult;
}): Promise<{
  position: DemoPositionRow;
  order: DemoOrderRow;
  account: DemoAccountRow;
  quote: LiveGoldQuote;
  slAutoApplied: boolean;
  tpAutoApplied: boolean;
  gateResult?: UnifiedPreExecutionGateResult;
}> {
  assertDemoTradingAuthority(params.userRole, 'فتح صفقات تجريبية');

  const recordDirectGateRejection = (args: {
    blockerSource: string;
    decisionClass: 'BLOCK' | 'REJECT';
    reasonCode: string;
    detail: string;
    status: number;
    gateResult?: UnifiedPreExecutionGateResult;
    spreadUsd?: number | null;
    maxSpreadUsd?: number | null;
    quoteTimestamp?: string | null;
    dataSource?: string | null;
  }) => {
    if (params.preEvaluatedGate) return;
    const role =
      args.blockerSource === 'MGR-004' || args.blockerSource === 'EMP-014'
        ? 'AUDITOR'
        : args.blockerSource === 'MGR-003' || args.blockerSource === 'EMP-011'
          ? 'RISK'
          : args.blockerSource === 'FREE_GOLD_FEED' ||
              args.blockerSource === 'EMP-010' ||
              args.blockerSource === 'EMP-008'
            ? 'MARKET_GUARD'
            : args.blockerSource === 'MGR-002' ||
                args.blockerSource === 'EMP-006' ||
                args.blockerSource === 'EMP-007' ||
                args.blockerSource === 'EMP-006/MGR-002'
              ? 'STRATEGY'
              : 'SYSTEM';
    const action =
      args.decisionClass === 'BLOCK'
        ? 'UNIFIED_PRE_EXECUTION_GATE_DIRECT_BLOCK'
        : 'UNIFIED_PRE_EXECUTION_GATE_DIRECT_REJECT';
    try {
      const txAudit = db.transaction(() => {
        appendAuditLog(args.blockerSource, role, action, 'demo_trade_requests', params.userId, {
          decisionClass: args.decisionClass,
          blockerSource: args.blockerSource,
          blockingSources: args.gateResult?.blockingSources ?? [args.blockerSource],
          auditorId: 'MGR-004',
          reasonCode: args.reasonCode,
          detail: args.detail,
          httpStatus: args.status,
          requestedDirection: params.direction,
          requestedLots: params.lots,
          autonomousMode: Boolean(params.autonomousMode),
          spreadUsd: args.spreadUsd ?? null,
          maxSpreadUsd: args.maxSpreadUsd ?? null,
          quoteTimestamp: args.quoteTimestamp ?? null,
          dataSource: args.dataSource ?? null,
          blockReasons: args.gateResult?.blockReasons ?? [
            { code: args.reasonCode, source: args.blockerSource, detail: args.detail },
          ],
        });
        addSystemEvent(
          'DEMO_TRADING',
          args.decisionClass === 'BLOCK' ? 'CRITICAL' : 'WARNING',
          `رفض/حظر مباشر قبل فتح صفقة (${args.blockerSource}: ${args.reasonCode})`,
          args.detail,
          args.blockerSource
        );
      });
      txAudit();
    } catch {
      // Never suppress or alter the protective rejection error if audit logging fails
    }
  };

  const {
    profile,
    contractSize: rawContractSize,
    leverage: rawLeverage,
    minLot: rawMinLot,
    lotStep: rawLotStep,
    maxLot: rawMaxLot,
    missingBrokerSpecs,
    maxOpenLots,
    maxRiskPerTradePct,
  } = getBrokerParameters();
  if (profile.halted === 1) {
    const errMsg = `النظام متوقف حالياً بواسطة Kill Switch (${profile.halt_reason || 'Emergency Halt'}). لا يمكن فتح صفقات جديدة.`;
    recordDirectGateRejection({
      blockerSource: 'MGR-003',
      decisionClass: 'BLOCK',
      reasonCode: 'MGR003_KILL_SWITCH_HALTED',
      detail: errMsg,
      status: 403,
    });
    throw Object.assign(new Error(errMsg), { status: 403, code: 'MGR003_KILL_SWITCH_HALTED' });
  }

  try {
    ensureEmp011Database();
    const emp011Halt = getActiveEmergencyHalt();
    if (emp011Halt.halted) {
      const errMsg = `توقف طوارئ EMP-011 مفعل (${emp011Halt.protectionLevel}): ${emp011Halt.triggers.join(' | ') || emp011Halt.eventId}`;
      recordDirectGateRejection({
        blockerSource: 'EMP-011',
        decisionClass: 'BLOCK',
        reasonCode: 'EMP011_EMERGENCY_HALT',
        detail: errMsg,
        status: 403,
      });
      throw Object.assign(new Error(errMsg), { status: 403, code: 'EMP011_EMERGENCY_HALT' });
    }
  } catch (haltErr) {
    if ((haltErr as { code?: string })?.code === 'EMP011_EMERGENCY_HALT') {
      throw haltErr;
    }
  }

  if (missingBrokerSpecs.length > 0) {
    const errMsg = `REQUEST_MORE_DATA: مواصفات الوسيط غير مكتملة (${missingBrokerSpecs.join('، ')}). تم رفض العملية التزاماً بحظر التخمين.`;
    recordDirectGateRejection({
      blockerSource: 'MGR-003',
      decisionClass: 'REJECT',
      reasonCode: 'REQUEST_MORE_DATA',
      detail: errMsg,
      status: 400,
    });
    throw Object.assign(new Error(errMsg), { status: 400, code: 'REQUEST_MORE_DATA', missingSpecs: missingBrokerSpecs });
  }

  const contractSize = rawContractSize!;
  const leverage = rawLeverage!;
  const minLot = rawMinLot!;
  const lotStep = rawLotStep!;
  const maxLot = rawMaxLot!;

  if (params.direction !== 'BUY' && params.direction !== 'SELL') {
    throw Object.assign(new Error('اتجاه الصفقة يجب أن يكون BUY أو SELL.'), { status: 400 });
  }

  const lots = Number(params.lots);
  if (!Number.isFinite(lots) || lots < minLot || lots > maxLot) {
    throw Object.assign(new Error(`حجم اللوت يجب أن يكون بين ${minLot} و ${maxLot}.`), { status: 400 });
  }
  let roundedLots = Number((Math.round(lots / lotStep) * lotStep).toFixed(2));
  if (Math.abs(roundedLots - lots) > 0.0001) {
    throw Object.assign(new Error(`حجم اللوت يجب أن يكون من مضاعفات ${lotStep}.`), { status: 400 });
  }

  // Use validated prefetched quote snapshot if supplied (single snapshot consistency), otherwise fetch fresh
  const quote = params.prefetchedQuote ?? (await fetchFreeLiveGoldQuote(true));

  let gateResult: UnifiedPreExecutionGateResult | undefined;
  if (params.autonomousMode) {
    const effectiveMaxSpread = params.maxSpreadUsd ?? DEFAULT_MAX_AUTONOMOUS_SPREAD_USD;
    const quoteGuard = evaluateLiveQuoteForAutonomousTrade(quote, {
      maxSpreadUsd: effectiveMaxSpread,
      nowMs: params.nowMs,
    });
    if (!quoteGuard.allowed) {
      const errMsg = `تم حظر فتح الصفقة التلقائية (${quoteGuard.reasonCode}): ${quoteGuard.detail}`;
      recordDirectGateRejection({
        blockerSource: 'FREE_GOLD_FEED',
        decisionClass: 'REJECT',
        reasonCode: quoteGuard.reasonCode || 'QUOTE_GUARD_BLOCKED',
        detail: errMsg,
        status: 400,
        spreadUsd: quoteGuard.spreadUsd ?? quote.spread,
        maxSpreadUsd: effectiveMaxSpread,
        quoteTimestamp: quote.timestamp,
        dataSource: quote.dataSource,
      });
      throw Object.assign(new Error(errMsg), {
        status: 400,
        code: quoteGuard.reasonCode,
        quoteGuard,
      });
    }

    const reusedGate =
      params.preEvaluatedGate &&
      params.preEvaluatedGate.quoteTimestamp === quote.timestamp &&
      params.preEvaluatedGate.finalSignal === params.direction
        ? params.preEvaluatedGate
        : undefined;

    gateResult =
      reusedGate ??
      evaluateUnifiedPreExecutionGate({
        direction: params.direction,
        signalConfidence: 70,
        quote,
        nowMs: params.nowMs,
        requestedLots: roundedLots,
        maxSpreadUsd: effectiveMaxSpread,
        autonomousMode: true,
        enforceRegimeAndSignals: true,
      });

    if (!gateResult.allowed) {
      const errMsg = `تم حظر الصفقة بواسطة بوابة القرار الموحدة (${gateResult.primaryBlockCode}): ${gateResult.primaryBlockReason}`;
      if (!reusedGate) {
        recordDirectGateRejection({
          blockerSource: gateResult.primaryBlockSource || 'UNIFIED_GATE',
          decisionClass: gateResult.decisionClass === 'BLOCK' ? 'BLOCK' : 'REJECT',
          reasonCode: gateResult.primaryBlockCode || 'UNIFIED_GATE_BLOCKED',
          detail: errMsg,
          status: 400,
          gateResult,
          spreadUsd: quote.spread,
          maxSpreadUsd: effectiveMaxSpread,
          quoteTimestamp: quote.timestamp,
          dataSource: quote.dataSource,
        });
      }
      throw Object.assign(new Error(errMsg), {
        status: 400,
        code: gateResult.primaryBlockCode || 'UNIFIED_GATE_BLOCKED',
        gateResult,
      });
    }

    if (gateResult.finalLots >= minLot && gateResult.finalLots <= roundedLots) {
      roundedLots = gateResult.finalLots;
    }
  }

  const marked = markToMarketOpenPositions(quote, params.userId, params.userEmail, params.userRole);
  const account = marked.account;

  const entryPrice = params.direction === 'BUY' ? quote.ask : quote.bid;
  const userSl =
    params.stopLoss !== undefined &&
    params.stopLoss !== null &&
    Number.isFinite(Number(params.stopLoss)) &&
    Number(params.stopLoss) > 0
      ? round2(Number(params.stopLoss))
      : null;
  const userTp =
    params.takeProfit !== undefined &&
    params.takeProfit !== null &&
    Number.isFinite(Number(params.takeProfit)) &&
    Number(params.takeProfit) > 0
      ? round2(Number(params.takeProfit))
      : null;

  const needsAutoSlTp = userSl === null || userTp === null;
  const rawAccountEquity = account.equity ?? account.balance;
  if (
    needsAutoSlTp &&
    (rawAccountEquity === null || rawAccountEquity === undefined || !Number.isFinite(Number(rawAccountEquity)) || Number(rawAccountEquity) <= 0)
  ) {
    throw Object.assign(
      new Error('REQUEST_MORE_DATA: رصيد/سيولة الحساب مفقودة — تم منع افتراض 10000 لحساب وقف الخسارة وجني الأرباح.'),
      { status: 400, code: 'REQUEST_MORE_DATA', missingFields: ['equity'] }
    );
  }
  const defaults = needsAutoSlTp
    ? computeDefaultDemoSlTp({
        direction: params.direction,
        entryPrice,
        lots: roundedLots,
        contractSize,
        equity: Number(rawAccountEquity),
        maxRiskPerTradePct,
        spread: quote.spread,
      })
    : null;

  const sl = userSl ?? defaults!.defaultStopLoss;
  const tp = userTp ?? defaults!.defaultTakeProfit;
  const slAutoApplied = userSl === null;
  const tpAutoApplied = userTp === null;

  if (params.direction === 'BUY' && sl >= entryPrice) {
    throw Object.assign(new Error(`لصفقة BUY يجب أن يكون وقف الخسارة (SL) أقل من سعر الدخول ($${entryPrice}).`), { status: 400 });
  }
  if (params.direction === 'SELL' && sl <= entryPrice) {
    throw Object.assign(new Error(`لصفقة SELL يجب أن يكون وقف الخسارة (SL) أعلى من سعر الدخول ($${entryPrice}).`), { status: 400 });
  }
  if (params.direction === 'BUY' && tp <= entryPrice) {
    throw Object.assign(new Error(`لصفقة BUY يجب أن يكون جني الأرباح (TP) أعلى من سعر الدخول ($${entryPrice}).`), { status: 400 });
  }
  if (params.direction === 'SELL' && tp >= entryPrice) {
    throw Object.assign(new Error(`لصفقة SELL يجب أن يكون جني الأرباح (TP) أقل من سعر الدخول ($${entryPrice}).`), { status: 400 });
  }

  const openLotsRow = db
    .prepare(`SELECT COALESCE(SUM(lots), 0) as totalLots FROM positions WHERE account_id = 'ACC-PRIMARY' AND status = 'OPEN'`)
    .get() as { totalLots: number };
  if (openLotsRow.totalLots + roundedLots > maxOpenLots) {
    throw Object.assign(
      new Error(`تجاوز حد اللوتات المفتوحة الأقصى (${maxOpenLots} Lots). المفتوح حالياً: ${round2(openLotsRow.totalLots)} Lots.`),
      { status: 400 }
    );
  }

  const requiredMargin = round2((roundedLots * contractSize * entryPrice) / leverage);
  if (requiredMargin > account.available_margin) {
    throw Object.assign(
      new Error(`الهامش المتاح غير كافٍ. الهامش المطلوب: $${requiredMargin} بينما المتاح: $${account.available_margin}.`),
      { status: 400 }
    );
  }

  // Initial mark-to-market unrealized PnL (Bid vs Ask immediate spread)
  const { pnl: initialUnrealizedPnl } = calcFloatingPnl(params.direction, entryPrice, quote, roundedLots, contractSize);

  const activeSession = params.tradingSessionId
    ? (db.prepare(`SELECT id FROM trading_sessions WHERE id = ? AND status = 'OPEN'`).get(params.tradingSessionId) as { id: string } | undefined)
    : (db
        .prepare(`SELECT id FROM trading_sessions WHERE user_id = ? AND status = 'OPEN' ORDER BY opened_at DESC LIMIT 1`)
        .get(params.userId) as { id: string } | undefined);

  const now = new Date().toISOString();
  const orderId = `ORD-DEMO-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const positionId = `POS-DEMO-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const execId = `EXE-DEMO-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const cleanNotes = typeof params.notes === 'string' && params.notes.trim() ? params.notes.trim().slice(0, 300) : null;

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO orders (
         id, account_id, opportunity_id, symbol, order_type, direction, lots,
         requested_price, filled_price, stop_loss, take_profit, price_source, status, created_by, created_at
       ) VALUES (?, 'ACC-PRIMARY', NULL, 'XAUUSD', 'MARKET_DEMO', ?, ?, ?, ?, ?, ?, ?, 'FILLED', ?, ?)`
    ).run(orderId, params.direction, roundedLots, entryPrice, entryPrice, sl, tp, quote.dataSource, params.userId, now);

    db.prepare(
      `INSERT INTO positions (
         id, account_id, user_id, symbol, direction, lots, open_price, close_price,
         stop_loss, take_profit, unrealized_pnl, realized_pnl, commission, spread, margin_used,
         price_source, trading_session_id, notes, status, opened_at, closed_at
       ) VALUES (?, 'ACC-PRIMARY', ?, 'XAUUSD', ?, ?, ?, NULL, ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, 'OPEN', ?, NULL)`
    ).run(
      positionId,
      params.userId,
      params.direction,
      roundedLots,
      entryPrice,
      sl,
      tp,
      initialUnrealizedPnl,
      quote.spread,
      requiredMargin,
      quote.dataSource,
      activeSession?.id ?? null,
      cleanNotes,
      now
    );

    db.prepare(
      `INSERT INTO execution_reports (id, order_id, executed_price, slippage, commission, status, notes, created_at)
       VALUES (?, ?, ?, 0, 0, 'FILLED_DEMO_LIVE', ?, ?)`
    ).run(
      execId,
      orderId,
      entryPrice,
      `تنفيذ تجريبي واقعي ${params.direction} ${roundedLots} XAUUSD @ $${entryPrice} (${quote.dataSource} Bid $${quote.bid} / Ask $${quote.ask})`,
      now
    );

    const txId = `TX-DOPEN-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const txPayload = JSON.stringify({
      positionId,
      orderId,
      direction: params.direction,
      lots: roundedLots,
      entryPrice,
      stopLoss: sl,
      takeProfit: tp,
      requiredMargin,
      priceSource: quote.dataSource,
    });

    db.prepare(
      `INSERT INTO institution_transactions (
         id, user_id, user_email, user_role, tx_type, symbol, title, summary, payload_json, status, page_context, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'DEMO_TRADE_OPENED', 'XAUUSD', ?, ?, ?, 'OPEN', 'trading-sessions', ?, ?)`
    ).run(
      txId,
      params.userId,
      params.userEmail,
      params.userRole,
      `فتح صفقة تجريبية ${params.direction} (${roundedLots} Lots)`,
      `سعر التنفيذ: $${entryPrice} (${quote.dataSource}) · الهامش المحجوز: $${requiredMargin}`,
      txPayload,
      now,
      now
    );

    void syncTransactionToPostgres({
      id: txId,
      user_id: params.userId,
      user_email: params.userEmail,
      user_role: params.userRole,
      tx_type: 'DEMO_TRADE_OPENED',
      symbol: 'XAUUSD',
      title: `فتح صفقة تجريبية ${params.direction} (${roundedLots} Lots)`,
      summary: `سعر التنفيذ: $${entryPrice} (${quote.dataSource}) · الهامش المحجوز: $${requiredMargin}`,
      payload_json: txPayload,
      status: 'OPEN',
      page_context: 'trading-sessions',
      created_at: now,
      updated_at: now,
    });
  });

  tx();

  const finalState = markToMarketOpenPositions(quote, params.userId, params.userEmail, params.userRole);
  appendAuditLog(params.userId, params.userRole, 'DEMO_TRADE_OPENED', 'positions', positionId, {
    orderId,
    direction: params.direction,
    lots: roundedLots,
    entryPrice,
    sl,
    tp,
    requiredMargin,
    priceSource: quote.dataSource,
  });

  addSystemEvent(
    'DEMO_TRADING',
    'INFO',
    `فتح صفقة تجريبية واقعية ${params.direction} XAUUSD`,
    `${roundedLots} Lots @ $${entryPrice} · ${quote.dataSource}`,
    params.userId
  );

  schedulePostgresSnapshotSync(db);

  return {
    position: db.prepare(`SELECT * FROM positions WHERE id = ?`).get(positionId) as DemoPositionRow,
    order: db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) as DemoOrderRow,
    account: finalState.account,
    quote,
    slAutoApplied,
    tpAutoApplied,
    gateResult,
  };
}

export async function closeDemoTrade(params: {
  positionId: string;
  userId: string;
  userEmail: string;
  userRole: string;
  notes?: string;
}): Promise<{
  position: DemoPositionRow;
  closingOrder: DemoOrderRow;
  account: DemoAccountRow;
  quote: LiveGoldQuote;
}> {
  assertDemoTradingAuthority(params.userRole, 'إغلاق الصفقات');

  const pos = db.prepare(`SELECT * FROM positions WHERE id = ?`).get(params.positionId) as DemoPositionRow | undefined;
  if (!pos) {
    throw Object.assign(new Error('الصفقة غير موجودة.'), { status: 404 });
  }
  if (pos.status !== 'OPEN') {
    throw Object.assign(new Error('هذه الصفقة مغلقة بالفعل.'), { status: 409 });
  }
  if (
    pos.user_id &&
    pos.user_id !== params.userId &&
    !['SUPER ADMIN', 'RISK OFFICER', 'CEO'].includes(params.userRole)
  ) {
    throw Object.assign(new Error('غير مصرح بإغلاق صفقة تابعة لمستخدم آخر.'), { status: 403 });
  }

  // Always close at the real live quote (Deriv WS or Yahoo+biquote fallback)
  const quote = await fetchFreeLiveGoldQuote(true);
  const closePrice = pos.direction === 'BUY' ? quote.bid : quote.ask;

  let closedResult!: ReturnType<typeof finalizePositionCloseInTx>;
  const tx = db.transaction(() => {
    const freshPos = db.prepare(`SELECT * FROM positions WHERE id = ?`).get(params.positionId) as DemoPositionRow;
    if (freshPos.status !== 'OPEN') {
      throw Object.assign(new Error('تم إغلاق الصفقة مسبقاً.'), { status: 409 });
    }
    closedResult = finalizePositionCloseInTx({
      position: freshPos,
      closePrice,
      closeStatus: 'CLOSED',
      priceSource: quote.dataSource,
      actorId: params.userId,
      actorEmail: params.userEmail,
      actorRole: params.userRole,
      notes: params.notes,
    });
  });
  tx();

  const updatedState = markToMarketOpenPositions(quote, params.userId, params.userEmail, params.userRole);

  appendAuditLog(params.userId, params.userRole, 'DEMO_TRADE_CLOSED', 'positions', pos.id, {
    direction: pos.direction,
    lots: pos.lots,
    openPrice: pos.open_price,
    closePrice,
    realizedPnl: closedResult.position.realized_pnl,
    newBalance: updatedState.account.balance,
    priceSource: quote.dataSource,
  });

  addSystemEvent(
    'DEMO_TRADING',
    (closedResult.position.realized_pnl ?? 0) >= 0 ? 'INFO' : 'WARNING',
    `إغلاق صفقة تجريبية ${pos.direction} XAUUSD`,
    `${pos.lots} Lots | دخول: $${pos.open_price} -> إغلاق: $${closePrice} | PnL: $${closedResult.position.realized_pnl}`,
    params.userId
  );

  schedulePostgresSnapshotSync(db);

  schedulePostCloseShadowLearning({
    tradeId: closedResult.position.id,
    direction: closedResult.position.direction,
    openPrice: closedResult.position.open_price,
    closePrice: Number(closedResult.position.close_price ?? closePrice),
    stopLoss: closedResult.position.stop_loss,
    takeProfit: closedResult.position.take_profit,
    realizedPnl: Number(closedResult.position.realized_pnl ?? 0),
    spreadAtEntryUsd: closedResult.position.spread,
    closedReason: 'MANUAL',
    openedAt: closedResult.position.opened_at,
    closedAt: closedResult.position.closed_at,
  });

  return {
    position: closedResult.position,
    closingOrder: closedResult.closingOrder,
    account: updatedState.account,
    quote,
  };
}

let demoPriceMonitorTimer: NodeJS.Timeout | null = null;
let demoPriceMonitorInFlight = false;
let demoPriceMonitorStartedAtMs = 0;
let demoPriceMonitorToken = 0;
let demoPriceMonitorIntervalMs = 15_000;
const PRICE_MONITOR_STALE_LOCK_MS = 60_000;
const PRICE_MONITOR_FETCH_TIMEOUT_MS = 12_000;
let lastPriceMonitorAt: string | null = null;
let lastPriceMonitorSuccessAt: string | null = null;
let lastPriceMonitorError: string | null = null;
let demoPriceMonitorConsecutiveErrors = 0;
let lastPriceMonitorCheckedOpen = false;
let lastAutoClosedTrades: AutoClosedDemoTrade[] = [];

export function getDemoPriceMonitorStats() {
  return {
    active: demoPriceMonitorTimer !== null,
    inFlight: demoPriceMonitorInFlight,
    intervalMs: demoPriceMonitorIntervalMs,
    lastRunAt: lastPriceMonitorAt,
    lastSuccessAt: lastPriceMonitorSuccessAt,
    lastCheckedOpenPositions: lastPriceMonitorCheckedOpen,
    lastError: lastPriceMonitorError,
    consecutiveErrors: demoPriceMonitorConsecutiveErrors,
    lastAutoClosedTrades,
  };
}

function fetchQuoteWithTimeout(timeoutMs: number): Promise<LiveGoldQuote> {
  return new Promise<LiveGoldQuote>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`DemoMonitor quote fetch timeout (${timeoutMs}ms)`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    fetchFreeLiveGoldQuote(true).then(
      (q) => {
        clearTimeout(timer);
        resolve(q);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export async function runDemoPriceMonitorTick(): Promise<{
  checked: boolean;
  openCount: number;
  autoClosedIds: string[];
  autoClosedTrades: AutoClosedDemoTrade[];
}> {
  if (demoPriceMonitorInFlight) {
    if (demoPriceMonitorStartedAtMs > 0 && Date.now() - demoPriceMonitorStartedAtMs > PRICE_MONITOR_STALE_LOCK_MS) {
      console.warn('[DemoMonitor] Stale monitor lock detected (>60s) — recovering safely.');
      demoPriceMonitorInFlight = false;
      demoPriceMonitorStartedAtMs = 0;
    } else {
      return { checked: false, openCount: 0, autoClosedIds: [], autoClosedTrades: [] };
    }
  }
  const openRow = db
    .prepare(`SELECT COUNT(*) as cnt FROM positions WHERE account_id = 'ACC-PRIMARY' AND status = 'OPEN'`)
    .get() as { cnt: number };

  if (!openRow || openRow.cnt === 0) {
    lastPriceMonitorAt = new Date().toISOString();
    lastPriceMonitorCheckedOpen = false;
    lastPriceMonitorError = null;
    demoPriceMonitorConsecutiveErrors = 0;
    return { checked: false, openCount: 0, autoClosedIds: [], autoClosedTrades: [] };
  }

  if (isOfflineBuildMode()) {
    lastPriceMonitorAt = new Date().toISOString();
    lastPriceMonitorCheckedOpen = false;
    lastPriceMonitorError = 'OFFLINE_BUILD_MODE';
    return { checked: false, openCount: openRow.cnt, autoClosedIds: [], autoClosedTrades: [] };
  }

  demoPriceMonitorInFlight = true;
  demoPriceMonitorStartedAtMs = Date.now();
  const myToken = ++demoPriceMonitorToken;
  try {
    const quote = await fetchQuoteWithTimeout(PRICE_MONITOR_FETCH_TIMEOUT_MS);
    const marked = markToMarketOpenPositions(quote, 'SYSTEM', 'system@supremegold.local', 'SYSTEM');
    const nowIso = new Date().toISOString();
    lastPriceMonitorAt = nowIso;
    lastPriceMonitorSuccessAt = nowIso;
    lastPriceMonitorCheckedOpen = true;
    lastPriceMonitorError = null;
    demoPriceMonitorConsecutiveErrors = 0;
    if (marked.autoClosedTrades.length > 0) {
      lastAutoClosedTrades = marked.autoClosedTrades;
      console.log(
        `[DemoMonitor] Auto-closed ${marked.autoClosedTrades.length} XAUUSD demo position(s) on ${quote.dataSource} SL/TP touch:`,
        marked.autoClosedTrades.map((t) => `${t.id}:${t.closeStatus}@$${t.closePrice}`).join(', ')
      );
    }
    return {
      checked: true,
      openCount: openRow.cnt,
      autoClosedIds: marked.autoClosedIds,
      autoClosedTrades: marked.autoClosedTrades,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    lastPriceMonitorAt = new Date().toISOString();
    lastPriceMonitorCheckedOpen = true;
    lastPriceMonitorError = msg;
    demoPriceMonitorConsecutiveErrors += 1;
    console.warn('[DemoMonitor] Live free feed check skipped:', msg);
    return { checked: false, openCount: openRow.cnt, autoClosedIds: [], autoClosedTrades: [] };
  } finally {
    if (demoPriceMonitorToken === myToken) {
      demoPriceMonitorInFlight = false;
      demoPriceMonitorStartedAtMs = 0;
    }
  }
}

export function startDemoPriceMonitor(intervalMs = 15_000): void {
  const nextInterval = Math.max(5000, intervalMs);
  if (demoPriceMonitorTimer) {
    if (demoPriceMonitorIntervalMs === nextInterval) return;
    clearInterval(demoPriceMonitorTimer);
    demoPriceMonitorTimer = null;
  }
  demoPriceMonitorIntervalMs = nextInterval;
  demoPriceMonitorTimer = setInterval(() => {
    void runDemoPriceMonitorTick();
  }, demoPriceMonitorIntervalMs);
  if (typeof demoPriceMonitorTimer.unref === 'function') {
    demoPriceMonitorTimer.unref();
  }
}

export function stopDemoPriceMonitor(): void {
  if (demoPriceMonitorTimer) {
    clearInterval(demoPriceMonitorTimer);
    demoPriceMonitorTimer = null;
  }
}
