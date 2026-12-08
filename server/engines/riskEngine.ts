import { appendAuditLog, addSystemEvent, createAlert, db } from '../db.ts';

export interface PositionSizingInput {
  accountCurrency: string;
  equity: number;
  riskPercentage: number;
  entryPrice: number;
  stopLoss: number;
  spreadPips: number;
  commissionPerLot: number;
  slippagePips: number;
}

export interface PositionSizingResult {
  valid: boolean;
  missingSpecs?: string[];
  error?: string;
  riskAmount?: number;
  estimatedLoss?: number;
  suggestedPositionSize?: number;
  marginEstimate?: number;
  riskStatus?: 'SAFE' | 'WARNING' | 'REJECTED';
  details?: {
    stopDistancePrice: number;
    pipValuePerLot: number;
    effectiveStopPips: number;
    maxAllowedRiskPct: number;
  };
}

export function getRiskProfile() {
  return db.prepare(`SELECT * FROM risk_profiles WHERE id = 'DEFAULT-RISK'`).get() as {
    id: string;
    name: string;
    max_daily_drawdown_pct: number;
    max_total_drawdown_pct: number;
    max_risk_per_trade_pct: number;
    max_open_lots: number;
    min_margin_level_pct: number;
    broker_contract_size: number | null;
    broker_tick_size: number | null;
    broker_tick_value: number | null;
    broker_leverage: number | null;
    broker_min_lot: number | null;
    broker_lot_step: number | null;
    broker_max_lot: number | null;
    halted: number;
    halt_reason: string | null;
    updated_by: string | null;
    updated_at: string;
  };
}

export function calculatePositionSize(input: PositionSizingInput): PositionSizingResult {
  const profile = getRiskProfile();

  // Strictly refuse calculation if broker contract specifications are missing!
  const missingSpecs: string[] = [];
  if (!profile.broker_contract_size || profile.broker_contract_size <= 0) missingSpecs.push('حجم العقد (Contract Size)');
  if (!profile.broker_tick_size || profile.broker_tick_size <= 0) missingSpecs.push('حجم النقطة (Tick Size)');
  if (!profile.broker_tick_value || profile.broker_tick_value <= 0) missingSpecs.push('قيمة النقطة (Tick Value)');
  if (!profile.broker_leverage || profile.broker_leverage <= 0) missingSpecs.push('الرافعة المالية (Leverage)');
  if (!profile.broker_min_lot || profile.broker_min_lot <= 0) missingSpecs.push('أقل حجم عقد (Min Lot)');
  if (!profile.broker_lot_step || profile.broker_lot_step <= 0) missingSpecs.push('خطوة العقد (Lot Step)');
  if (!profile.broker_max_lot || profile.broker_max_lot <= 0) missingSpecs.push('أقصى حجم عقد (Max Lot)');

  if (missingSpecs.length > 0) {
    return {
      valid: false,
      missingSpecs,
      error: 'مواصفات الوسيط (Contract Specifications) غير مكتملة. لا يمكن حساب حجم العقد بأمان قبل تحديدها.',
    };
  }

  if (profile.halted === 1) {
    return {
      valid: false,
      error: 'النظام في حالة إيقاف طوارئ (Kill Switch Active). يُمنع احتساب أو إنشاء أوامر جديدة.',
      riskStatus: 'REJECTED',
    };
  }

  if (input.equity <= 0 || input.riskPercentage <= 0 || input.entryPrice <= 0 || input.stopLoss <= 0) {
    return {
      valid: false,
      error: 'يرجى إدخال قيم موجبة صالحة لرأس المال ونسبة المخاطرة وسعر الدخول ووقف الخسارة.',
    };
  }

  const stopDistancePrice = Math.abs(input.entryPrice - input.stopLoss);
  if (stopDistancePrice <= 0) {
    return {
      valid: false,
      error: 'يجب أن يختلف سعر وقف الخسارة عن سعر الدخول.',
    };
  }

  const tickSize = profile.broker_tick_size!;
  const tickValue = profile.broker_tick_value!;
  const contractSize = profile.broker_contract_size!;
  const leverage = profile.broker_leverage!;
  const minLot = profile.broker_min_lot!;
  const lotStep = profile.broker_lot_step!;
  const maxLot = profile.broker_max_lot!;

  const stopTicks = stopDistancePrice / tickSize;
  const slippageTicks = Math.max(0, input.slippagePips);
  const spreadTicks = Math.max(0, input.spreadPips);
  const effectiveTicks = stopTicks + slippageTicks + spreadTicks;

  const riskAmount = input.equity * (input.riskPercentage / 100);
  const lossPerLot = effectiveTicks * tickValue + Math.max(0, input.commissionPerLot);

  if (lossPerLot <= 0) {
    return { valid: false, error: 'تعذر احتساب الخسارة لكل عقد.' };
  }

  const rawLots = riskAmount / lossPerLot;
  const steppedLots = Math.floor(rawLots / lotStep) * lotStep;
  const clampedLots = Math.min(Math.max(steppedLots, 0), Math.min(maxLot, profile.max_open_lots));
  const suggestedPositionSize = Number(clampedLots.toFixed(2));

  const estimatedLoss = Number((suggestedPositionSize * lossPerLot).toFixed(2));
  const marginEstimate = Number(((suggestedPositionSize * contractSize * input.entryPrice) / leverage).toFixed(2));

  let riskStatus: 'SAFE' | 'WARNING' | 'REJECTED' = 'SAFE';
  if (input.riskPercentage > profile.max_risk_per_trade_pct) {
    riskStatus = 'REJECTED';
  } else if (suggestedPositionSize < minLot) {
    riskStatus = 'REJECTED';
  } else if (input.riskPercentage >= profile.max_risk_per_trade_pct * 0.8 || marginEstimate > input.equity * 0.35) {
    riskStatus = 'WARNING';
  }

  return {
    valid: true,
    riskAmount: Number(riskAmount.toFixed(2)),
    estimatedLoss,
    suggestedPositionSize,
    marginEstimate,
    riskStatus,
    details: {
      stopDistancePrice: Number(stopDistancePrice.toFixed(2)),
      pipValuePerLot: Number((tickValue / tickSize).toFixed(2)),
      effectiveStopPips: Number(effectiveTicks.toFixed(1)),
      maxAllowedRiskPct: profile.max_risk_per_trade_pct,
    },
  };
}

export function triggerEmergencyKillSwitch(actorId: string, actorRole: string, reason: string) {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE risk_profiles SET halted = 1, halt_reason = ?, updated_by = ?, updated_at = ? WHERE id = 'DEFAULT-RISK'`
  ).run(reason, actorId, now);

  // Halt any pending orders without blindly closing active positions!
  const haltedOrders = db
    .prepare(`UPDATE orders SET status = 'HALTED_BY_KILL_SWITCH' WHERE status IN ('PENDING_RISK', 'APPROVED')`)
    .run();

  const openPositions = db.prepare(`SELECT COUNT(*) as cnt FROM positions WHERE status = 'OPEN'`).get() as { cnt: number };

  const riskEvtId = `RSK-${Date.now()}`;
  db.prepare(
    `INSERT INTO risk_events (id, event_type, severity, message, target_ref, action_taken, actor_id, created_at)
     VALUES (?, 'EMERGENCY_KILL_SWITCH', 'CRITICAL', ?, 'SYSTEM_WIDE', ?, ?, ?)`
  ).run(
    riskEvtId,
    reason,
    `تم تجميد إنشاء الأوامر الجديدة وإلغاء ${haltedOrders.changes} أمر معلق. المراكز المفتوحة (${openPositions.cnt}) بقيت قيد المراقبة دون إغلاق أعمى.`,
    actorId,
    now
  );

  createAlert(
    'System Emergency',
    'CRITICAL',
    `تفعيل زر الطوارئ Kill Switch: ${reason}`,
    'MGR-003 / EMP-011',
    'حظر الأوامر الجديدة فوراً وفحص المراكز المفتوحة يدوياً قبل أي استئناف.'
  );

  addSystemEvent(
    'RISK',
    'CRITICAL',
    'تفعيل إيقاف الطوارئ (Emergency Kill Switch)',
    `السبب: ${reason} · أوامر متوقفة: ${haltedOrders.changes} · مراكز مفتوحة قيد الفحص: ${openPositions.cnt}`,
    actorId
  );

  appendAuditLog(actorId, actorRole, 'TRIGGER_KILL_SWITCH', 'risk_profiles', 'DEFAULT-RISK', {
    reason,
    haltedOrders: haltedOrders.changes,
    openPositionsInspected: openPositions.cnt,
  });

  return {
    halted: true,
    reason,
    haltedOrdersCount: haltedOrders.changes,
    openPositionsInspected: openPositions.cnt,
    timestamp: now,
  };
}
