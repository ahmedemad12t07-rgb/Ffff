import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { db } from '../db.ts';
import { requireAuth } from '../auth.ts';
import {
  DEFAULT_MAX_AUTONOMOUS_SPREAD_USD,
  getStoredLatestGoldQuote,
  isGoldMarketClosedUtc,
} from './freeGoldFeedEngine.ts';

export type Emp010SessionCode =
  | 'MARKET_CLOSED_UTC'
  | 'ROLLOVER_PACIFIC'
  | 'ASIAN_SESSION'
  | 'LONDON_SESSION'
  | 'LONDON_NEWYORK_OVERLAP'
  | 'NEWYORK_PM_SESSION';

export type Emp010TradeEligibility = 'ALLOW' | 'CAUTION_REDUCED' | 'BLOCKED';

export interface Emp010SessionEvaluation {
  specialistId: 'EMP-010';
  status: 'OK' | 'SESSION_BLOCKED' | 'CAUTION';
  utcTime: string;
  hourUtc: number;
  minuteUtc: number;
  activeSession: Emp010SessionCode;
  expectedLiquidity: string;
  clarity: string;
  marketCondition: string;
  spreadUsd: number | null;
  spreadStatus: 'AVAILABLE' | 'UNAVAILABLE';
  typicalSpreadUsd: number;
  maxAllowedSpreadUsd: number;
  spreadToNormalRatio: number | null;
  tradeEligibility: Emp010TradeEligibility;
  sizeMultiplier: number;
  confidenceAdjustment: number;
  blockReason: string | null;
  warnings: string[];
  snapshotId: string | null;
}

export function ensureEmp010Database(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS emp010_session_snapshots (
      id TEXT PRIMARY KEY,
      cycle_id TEXT,
      utc_time TEXT NOT NULL,
      hour_utc INTEGER NOT NULL,
      active_session TEXT NOT NULL,
      expected_liquidity TEXT NOT NULL,
      clarity TEXT NOT NULL,
      volatility_class TEXT NOT NULL,
      spread_usd REAL,
      spread_status TEXT NOT NULL DEFAULT 'UNAVAILABLE',
      typical_spread_usd REAL NOT NULL,
      spread_to_normal_ratio REAL,
      trade_eligibility TEXT NOT NULL,
      size_multiplier REAL NOT NULL,
      confidence_adjustment REAL NOT NULL,
      block_reason TEXT,
      warnings_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_emp010_snapshots_created ON emp010_session_snapshots(created_at DESC);
  `);
  try {
    const cols = db.prepare(`PRAGMA table_info(emp010_session_snapshots)`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'spread_status')) {
      db.exec(`ALTER TABLE emp010_session_snapshots ADD COLUMN spread_status TEXT NOT NULL DEFAULT 'UNAVAILABLE'`);
    }
  } catch {
    // non-fatal migration check
  }
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

export function evaluateSessionAndLiquidityConditions(options?: {
  dateUtc?: Date;
  nowMs?: number;
  spreadUsd?: number | null;
  spreadReported?: boolean;
  maxSpreadUsd?: number;
  volatilityClass?: string;
  atr14?: number | null;
  cycleId?: string | null;
  persistSnapshot?: boolean;
}): Emp010SessionEvaluation {
  const nowMs =
    typeof options?.nowMs === 'number' && Number.isFinite(options.nowMs)
      ? options.nowMs
      : options?.dateUtc
        ? options.dateUtc.getTime()
        : Date.now();
  const dateUtc = new Date(nowMs);
  const utcIso = dateUtc.toISOString();
  const hourUtc = dateUtc.getUTCHours();
  const minuteUtc = dateUtc.getUTCMinutes();
  const volatilityClass = options?.volatilityClass || 'NORMAL VOLATILITY';
  const maxAllowedSpreadUsd =
    typeof options?.maxSpreadUsd === 'number' && options.maxSpreadUsd > 0
      ? options.maxSpreadUsd
      : DEFAULT_MAX_AUTONOMOUS_SPREAD_USD;

  let spreadUsd: number | null =
    options?.spreadReported !== false &&
    typeof options?.spreadUsd === 'number' &&
    Number.isFinite(options.spreadUsd) &&
    options.spreadUsd >= 0
      ? round2(options.spreadUsd)
      : null;

  if (spreadUsd === null && options?.spreadReported !== false && options?.spreadUsd === undefined) {
    const stored = getStoredLatestGoldQuote(nowMs);
    if (
      stored &&
      stored.spreadReported !== false &&
      typeof stored.spread === 'number' &&
      Number.isFinite(stored.spread) &&
      stored.spread >= 0
    ) {
      spreadUsd = round2(stored.spread);
    }
  }

  const spreadStatus: 'AVAILABLE' | 'UNAVAILABLE' = spreadUsd !== null ? 'AVAILABLE' : 'UNAVAILABLE';

  const closure = isGoldMarketClosedUtc(nowMs);
  const warnings: string[] = [];
  let activeSession: Emp010SessionCode = 'ASIAN_SESSION';
  let expectedLiquidity = 'LOW_TO_MODERATE';
  let clarity = 'MODERATE_ASIAN';
  let typicalSpreadUsd = 0.45;
  let tradeEligibility: Emp010TradeEligibility = 'ALLOW';
  let sizeMultiplier = 1.0;
  let confidenceAdjustment = 0;
  let blockReason: string | null = null;

  if (closure.closed) {
    activeSession = 'MARKET_CLOSED_UTC';
    expectedLiquidity = 'MARKET_CLOSED';
    clarity = 'CLOSED_NO_LIQUIDITY';
    typicalSpreadUsd = 1.5;
    tradeEligibility = 'BLOCKED';
    sizeMultiplier = 0;
    confidenceAdjustment = -100;
    blockReason = closure.detail;
    warnings.push(closure.detail);
  } else if (hourUtc >= 21 || hourUtc < 1) {
    activeSession = 'ROLLOVER_PACIFIC';
    expectedLiquidity = 'LOW_WIDE_SPREAD_RISK';
    typicalSpreadUsd = 0.75;

    const totalUtcMin = hourUtc * 60 + minuteUtc;
    const inCoreRolloverWindow =
      totalUtcMin >= 21 * 60 + 45 || totalUtcMin < 0 * 60 + 15; // 21:45–00:15 UTC thin transition around break
    const wideForRollover = spreadUsd !== null && spreadUsd > Math.min(maxAllowedSpreadUsd, 0.45);
    const highVolRollover = volatilityClass === 'HIGH VOLATILITY';

    if (inCoreRolloverWindow || wideForRollover || highVolRollover) {
      clarity = 'ILLIQUID_ROLLOVER_BLOCK';
      tradeEligibility = 'BLOCKED';
      sizeMultiplier = 0;
      confidenceAdjustment = -30;
      blockReason = `جلسة الانتقال/التمديد اليومي (${activeSession} ${String(hourUtc).padStart(2, '0')}:${String(minuteUtc).padStart(2, '0')} UTC) ذات سيولة منخفضة ومخاطر اتساع السبريد.`;
      warnings.push(blockReason);
    } else {
      clarity = 'LOW_LIQUIDITY_TRANSITION';
      tradeEligibility = 'CAUTION_REDUCED';
      sizeMultiplier = 0.5;
      confidenceAdjustment = -12;
      warnings.push('سيولة انتقال الباسيفيك/التمديد منخفضة — تقليص الحجم والثقة.');
    }
  } else if (hourUtc >= 1 && hourUtc < 7) {
    activeSession = 'ASIAN_SESSION';
    expectedLiquidity = 'LOW_TO_MODERATE';
    typicalSpreadUsd = 0.45;
    if (spreadUsd !== null && spreadUsd > 0.45) {
      clarity = 'ASIAN_WIDE_SPREAD_CAUTION';
      tradeEligibility = 'CAUTION_REDUCED';
      sizeMultiplier = 0.75;
      confidenceAdjustment = -8;
      warnings.push(`سبريد الجلسة الآسيوية ($${spreadUsd}) أعلى من المعتاد ($${typicalSpreadUsd}).`);
    } else {
      clarity = 'MODERATE_ASIAN';
    }
  } else if (hourUtc >= 7 && hourUtc < 12) {
    activeSession = 'LONDON_SESSION';
    expectedLiquidity = 'HIGH_INSTITUTIONAL';
    typicalSpreadUsd = 0.30;
    clarity = 'HIGH_INSTITUTIONAL';
  } else if (hourUtc >= 12 && hourUtc < 16) {
    activeSession = 'LONDON_NEWYORK_OVERLAP';
    expectedLiquidity = 'PEAK_LIQUIDITY';
    typicalSpreadUsd = 0.25;
    clarity = 'PEAK_OVERLAP';
    confidenceAdjustment = 3;
  } else {
    activeSession = 'NEWYORK_PM_SESSION';
    expectedLiquidity = 'MODERATE_HIGH';
    typicalSpreadUsd = 0.35;
    if (hourUtc >= 20) {
      clarity = 'LATE_NY_WIND_DOWN';
      tradeEligibility = 'CAUTION_REDUCED';
      sizeMultiplier = 0.75;
      confidenceAdjustment = -6;
      warnings.push('ساعة الإغلاق المتأخرة لنيويورك (20:00–20:59 UTC) — حذر في السيولة.');
    } else {
      clarity = 'HIGH_NY';
    }
  }

  const spreadToNormalRatio =
    spreadUsd !== null && typicalSpreadUsd > 0 ? round2(spreadUsd / typicalSpreadUsd) : null;

  if (spreadUsd !== null && spreadUsd > maxAllowedSpreadUsd) {
    tradeEligibility = 'BLOCKED';
    sizeMultiplier = 0;
    confidenceAdjustment = Math.min(confidenceAdjustment, -25);
    blockReason = `السبريد الحالي ($${spreadUsd}) يتجاوز سقف الجلسة المسموح ($${maxAllowedSpreadUsd}).`;
    warnings.push(blockReason);
  } else if (
    tradeEligibility !== 'BLOCKED' &&
    spreadToNormalRatio !== null &&
    spreadToNormalRatio >= 1.9 &&
    spreadUsd !== null &&
    spreadUsd > 0.45
  ) {
    tradeEligibility = 'CAUTION_REDUCED';
    sizeMultiplier = Math.min(sizeMultiplier, 0.5);
    confidenceAdjustment = Math.min(confidenceAdjustment, -10);
    warnings.push(
      `السبريد الحالي ($${spreadUsd}) يعادل ${spreadToNormalRatio}× متوسط جلسة ${activeSession} ($${typicalSpreadUsd}).`
    );
  }

  if (volatilityClass === 'HIGH VOLATILITY' && tradeEligibility === 'ALLOW') {
    tradeEligibility = 'CAUTION_REDUCED';
    sizeMultiplier = Math.min(sizeMultiplier, 0.75);
    confidenceAdjustment -= 5;
    warnings.push('تقلب مرتفع خلال الجلسة — تخفيض معامل حجم الصفقة.');
  }

  if (spreadStatus === 'UNAVAILABLE') {
    const unavailMsg = 'السبريد الفعلي غير متوفر (UNAVAILABLE) — تم منع افتراض سبريد ثابت وحظر التقييم التنفيذي.';
    warnings.push(unavailMsg);
    if (tradeEligibility !== 'BLOCKED') {
      clarity = 'SPREAD_UNAVAILABLE_BLOCK';
      tradeEligibility = 'BLOCKED';
      sizeMultiplier = 0;
      confidenceAdjustment = Math.min(confidenceAdjustment, -25);
      blockReason = unavailMsg;
    }
  }

  const status: Emp010SessionEvaluation['status'] =
    tradeEligibility === 'BLOCKED'
      ? 'SESSION_BLOCKED'
      : tradeEligibility === 'CAUTION_REDUCED'
        ? 'CAUTION'
        : 'OK';

  let snapshotId: string | null = null;
  if (options?.persistSnapshot) {
    try {
      ensureEmp010Database();
      snapshotId = `EMP10-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      db.prepare(
        `INSERT INTO emp010_session_snapshots (
           id, cycle_id, utc_time, hour_utc, active_session, expected_liquidity,
           clarity, volatility_class, spread_usd, spread_status, typical_spread_usd, spread_to_normal_ratio,
           trade_eligibility, size_multiplier, confidence_adjustment, block_reason, warnings_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        snapshotId,
        options.cycleId ?? null,
        utcIso,
        hourUtc,
        activeSession,
        expectedLiquidity,
        clarity,
        volatilityClass,
        spreadUsd,
        spreadStatus,
        typicalSpreadUsd,
        spreadToNormalRatio,
        tradeEligibility,
        sizeMultiplier,
        confidenceAdjustment,
        blockReason,
        JSON.stringify(warnings),
        utcIso
      );

      db.prepare(
        `UPDATE mgr1_specialists
         SET implementation_status = 'COMPLETED',
             connection_status = 'CONNECTED',
             data_status = ?,
             last_run_at = ?,
             last_output_json = ?,
             updated_at = ?
         WHERE specialist_id = 'EMP-010'`
      ).run(
        tradeEligibility === 'BLOCKED' ? 'SESSION_RESTRICTED' : 'DATA_READY',
        utcIso,
        JSON.stringify({
          specialistId: 'EMP-010',
          activeSession,
          expectedLiquidity,
          clarity,
          tradeEligibility,
          sizeMultiplier,
          spreadUsd,
          spreadStatus,
          spreadToNormalRatio,
          blockReason,
          warnings,
        }),
        utcIso
      );
    } catch {
      snapshotId = null;
    }
  }

  return {
    specialistId: 'EMP-010',
    status,
    utcTime: utcIso,
    hourUtc,
    minuteUtc,
    activeSession,
    expectedLiquidity,
    clarity,
    marketCondition: `${activeSession} · ${volatilityClass} · ${tradeEligibility}`,
    spreadUsd,
    spreadStatus,
    typicalSpreadUsd,
    maxAllowedSpreadUsd,
    spreadToNormalRatio,
    tradeEligibility,
    sizeMultiplier,
    confidenceAdjustment,
    blockReason,
    warnings,
    snapshotId,
  };
}

export function getEmp010Overview() {
  ensureEmp010Database();
  const current = evaluateSessionAndLiquidityConditions({ persistSnapshot: false });
  const snapshots = db
    .prepare(`SELECT * FROM emp010_session_snapshots ORDER BY created_at DESC LIMIT 30`)
    .all();
  const specialist = db
    .prepare(`SELECT * FROM mgr1_specialists WHERE specialist_id = 'EMP-010'`)
    .get();
  return {
    specialistId: 'EMP-010',
    nameEn: 'Trading Sessions & Liquidity Specialist',
    nameAr: 'مراقب جلسات التداول والسيولة والسبريد',
    current,
    snapshots,
    specialist,
  };
}

export function registerEmp010Routes(app: Express): void {
  ensureEmp010Database();

  app.get('/api/emp010/overview', requireAuth, (_req: Request, res: Response) => {
    try {
      res.json(getEmp010Overview());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'تعذر تحميل بيانات وحدة EMP-010.',
      });
    }
  });

  app.post('/api/emp010/evaluate', requireAuth, (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        spreadUsd?: number | null;
        volatilityClass?: string;
        persistSnapshot?: boolean;
      };
      const evaluation = evaluateSessionAndLiquidityConditions({
        spreadUsd: body.spreadUsd,
        volatilityClass: body.volatilityClass,
        persistSnapshot: Boolean(body.persistSnapshot ?? true),
      });
      res.json({ evaluation });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'تعذر تقييم الجلسة عبر EMP-010.',
      });
    }
  });
}
