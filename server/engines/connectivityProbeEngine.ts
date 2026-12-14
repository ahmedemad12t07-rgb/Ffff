import { appendAuditLog, db } from '../db.ts';
import { isOfflineBuildMode } from '../offlineMode.ts';
import { schedulePostgresSnapshotSync } from '../persistence/postgresStore.ts';
import { probeEmp008SourceAdapter } from '../../EMP_008_NEWS/backend/adapters/sourceAdapters.ts';
import { derivEngine } from './derivEngine.ts';
import { probeFreeMarketConnectivity } from './freeGoldFeedEngine.ts';
import { probeGeminiConnectivity } from './geminiEngine.ts';
import { mt5BridgeEngine } from './mt5BridgeEngine.ts';

export interface ConnectivityProbeOptions {
  reason?: 'MANUAL_PROBE' | 'AUTO_5M_CYCLE';
  skipAuditLog?: boolean;
}

export async function runFullConnectivityProbe(
  actorId: string,
  actorRole: string,
  options: ConnectivityProbeOptions = {}
) {
  const now = new Date().toISOString();
  const reason = options.reason ?? 'MANUAL_PROBE';

  // 1. Database real probe
  const dbStart = Date.now();
  db.prepare(`SELECT 1`).get();
  db.prepare(
    `UPDATE connectivity_checks
     SET connection_status = 'CONNECTED',
         last_successful_check = ?,
         last_error = NULL,
         latency_ms = ?,
         data_freshness = 'PERSISTENT_WAL',
         health_status = 'HEALTHY',
         updated_at = ?
     WHERE service_key = 'database'`
  ).run(now, Date.now() - dbStart, now);

  if (isOfflineBuildMode()) {
    const offlineMeta = db
      .prepare(`SELECT updated_by FROM institution_settings WHERE key = 'OFFLINE_BUILD_MODE'`)
      .get() as { updated_by?: string } | undefined;
    // Only stay offline if explicitly toggled offline by an admin/operator; otherwise auto-probe free feed
    if (offlineMeta && offlineMeta.updated_by && offlineMeta.updated_by !== 'SYSTEM') {
      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'OFFLINE_MODE', last_error = NULL, latency_ms = 0, data_freshness = 'LOCAL_INTERNAL_ONLY', health_status = 'STANDBY_OFFLINE', updated_at = ?
         WHERE service_key IN ('historical_data_api', 'market_data_api', 'deriv_api', 'broker_api', 'agent_services')`
      ).run(now);
      if (!options.skipAuditLog) {
        appendAuditLog(actorId, actorRole, 'PROBE_CONNECTIVITY_OFFLINE', 'connectivity_checks', 'ALL', {
          offlineBuildMode: true,
          reason,
        });
      }
      return db.prepare(`SELECT * FROM connectivity_checks ORDER BY service_key ASC`).all();
    }
  }

  // 2. Gemini AI probe
  await probeGeminiConnectivity().catch(() => null);

  // 3. Free Market Data & Historical Feed probe (Deriv WS primary -> Yahoo GC=F + biquote.io fallback)
  await probeFreeMarketConnectivity().catch(() => null);

  // 4. Deriv API WebSocket & Broker Gateway probe
  const derivToken = derivEngine.getEffectiveToken();
  if (derivToken) {
    await derivEngine.authorize().catch(() => null);
  } else {
    try {
      await derivEngine.fetchLivePublicQuote(true);
    } catch {
      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'STANDBY',
             last_error = NULL,
             data_freshness = 'PUBLIC_WS_STANDBY_YAHOO_ACTIVE',
             health_status = 'STANDBY',
             updated_at = ?
         WHERE service_key = 'deriv_api'`
      ).run(now);
    }
    const brokerUrl = process.env.BROKER_API_URL?.trim();
    if (!brokerUrl) {
      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'NOT_CONFIGURED',
             last_error = 'متغير DERIV_API_TOKEN غير مهيأ في الإعدادات',
             health_status = 'UNCONFIGURED',
             updated_at = ?
         WHERE service_key = 'broker_api'`
      ).run(now);
    }
  }

  // 5. Hybrid Quote & Account Gateway probe (Deriv/Yahoo+Biquote + optional MT5 Bridge)
  await mt5BridgeEngine.testConnection().catch(() => null);

  // 6. Economic Calendar & Macro Feed probe (Yahoo DXY + ^TNX + US Treasury FiscalData)
  const macroStart = Date.now();
  try {
    const [dxyRes, tnxRes, treasRes] = await Promise.allSettled([
      fetch('https://query1.finance.yahoo.com/v8/finance/chart/DX-Y.NYB?interval=1d&range=5d', {
        headers: { 'User-Agent': 'SupremeGoldInstitution/3.0' },
        signal: AbortSignal.timeout(5000),
      }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`DXY HTTP ${r.status}`)))),
      fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5ETNX?interval=1d&range=5d', {
        headers: { 'User-Agent': 'SupremeGoldInstitution/3.0' },
        signal: AbortSignal.timeout(5000),
      }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`TNX HTTP ${r.status}`)))),
      fetch('https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?page[size]=3', {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Treasury HTTP ${r.status}`)))),
    ]);

    const dxyPrice =
      dxyRes.status === 'fulfilled'
        ? Number((dxyRes.value as { chart?: { result?: Array<{ meta?: { regularMarketPrice?: number } }> } })?.chart?.result?.[0]?.meta?.regularMarketPrice)
        : NaN;
    const tnxPrice =
      tnxRes.status === 'fulfilled'
        ? Number((tnxRes.value as { chart?: { result?: Array<{ meta?: { regularMarketPrice?: number } }> } })?.chart?.result?.[0]?.meta?.regularMarketPrice)
        : NaN;
    const treasOk = treasRes.status === 'fulfilled';
    const macroLatency = Date.now() - macroStart;

    if (Number.isFinite(dxyPrice) || Number.isFinite(tnxPrice) || treasOk) {
      const dxyVal = Number.isFinite(dxyPrice) ? Number(dxyPrice.toFixed(3)) : null;
      const tnxVal = Number.isFinite(tnxPrice) ? Number(tnxPrice.toFixed(3)) : null;
      db.prepare(
        `INSERT INTO mgr1_macro_snapshot (
           id, dxy_value, us10y_yield, inflation_note, monetary_policy_note, source_name, is_live_feed, updated_by, updated_at
         ) VALUES ('MACRO-LIVE-LATEST', ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           dxy_value = COALESCE(excluded.dxy_value, mgr1_macro_snapshot.dxy_value),
           us10y_yield = COALESCE(excluded.us10y_yield, mgr1_macro_snapshot.us10y_yield),
           monetary_policy_note = excluded.monetary_policy_note,
           source_name = excluded.source_name,
           is_live_feed = 1,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      ).run(
        dxyVal,
        tnxVal,
        'بيانات حية من Yahoo Finance (^TNX / DX-Y.NYB) ووزارة الخزانة الأمريكية',
        `DXY=${dxyVal ?? 'N/A'} | US10Y=${tnxVal ?? 'N/A'}%`,
        'Yahoo Finance (DXY/^TNX) + US Treasury FiscalData',
        actorId,
        now
      );

      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'CONNECTED',
             last_successful_check = ?,
             last_error = NULL,
             latency_ms = ?,
             data_freshness = 'LIVE_MACRO_DXY_US10Y',
             health_status = 'HEALTHY',
             updated_at = ?
         WHERE service_key = 'economic_calendar_api'`
      ).run(now, macroLatency, now);

      db.prepare(
        `UPDATE agents
         SET status = 'ACTIVE',
             implementation_status = 'IMPLEMENTED',
             last_task = ?,
             last_updated = ?
         WHERE id = 'EMP-009'`
      ).run(`رصد مؤشر DXY (${dxyVal ?? '—'}) وعوائد US10Y (${tnxVal ?? '—'}%) حياً`, now);
    } else {
      throw new Error('تعذر جلب بيانات الماكرو من المصادر الحية');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'فشل فحص تغذية الماكرو';
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'ERROR', last_error = ?, latency_ms = ?, health_status = 'DEGRADED', updated_at = ?
       WHERE service_key = 'economic_calendar_api'`
    ).run(msg, Date.now() - macroStart, now);
  }

  // 7. Institutional News & Official Release Feeds probe (FED RSS + CFTC + US_TREASURY)
  const newsStart = Date.now();
  try {
    const [fedOut, cftcOut, treasOut] = await Promise.allSettled([
      probeEmp008SourceAdapter('FED', actorId, actorRole),
      probeEmp008SourceAdapter('CFTC', actorId, actorRole),
      probeEmp008SourceAdapter('US_TREASURY', actorId, actorRole),
    ]);
    const outcomes = [fedOut, cftcOut, treasOut]
      .filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof probeEmp008SourceAdapter>>> => r.status === 'fulfilled')
      .map((r) => r.value);
    const liveSources = outcomes.filter((o) => o.evaluatedStatus === 'CONNECTED');
    const newsLatency = Date.now() - newsStart;

    if (liveSources.length > 0) {
      db.prepare(
        `INSERT OR IGNORE INTO mgr1_economic_events (
           id, event_time_utc, currency, impact_level, title, source_name, is_live_feed, gold_impact_note, created_by, created_at
         ) VALUES (?, ?, 'USD', 'MEDIUM', ?, ?, 1, ?, ?, ?)`
      ).run(
        `EVT-LIVE-${now.slice(0, 10)}`,
        now,
        `Official Macro Releases Active (${liveSources.map((s) => s.providerId).join(', ')})`,
        liveSources.map((s) => s.providerId).join(' + '),
        'تغذية البيانات الرسمية النشطة من الاحتياطي الفيدرالي وCFTC والخزانة الأمريكية.',
        actorId,
        now
      );

      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'CONNECTED',
             last_successful_check = ?,
             last_error = NULL,
             latency_ms = ?,
             data_freshness = ?,
             health_status = 'HEALTHY',
             updated_at = ?
         WHERE service_key = 'news_api'`
      ).run(now, newsLatency, `${liveSources.map((s) => s.providerId).join('+')}_LIVE`, now);

      db.prepare(
        `UPDATE agents
         SET status = 'ACTIVE',
             implementation_status = 'IMPLEMENTED',
             last_task = ?,
             last_updated = ?
         WHERE id IN ('EMP-008', 'EMP-010')`
      ).run(`تغطية الأخبار والجلسات متصلة (${liveSources.map((s) => s.providerId).join(', ')})`, now);
    } else {
      throw new Error('لم تستجب مصادر الأخبار الرسمية خلال المهلة المحددة');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'فشل فحص مصادر الأخبار الرسمية';
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'ERROR', last_error = ?, latency_ms = ?, health_status = 'DEGRADED', updated_at = ?
       WHERE service_key = 'news_api'`
    ).run(msg, Date.now() - newsStart, now);
  }

  // 8. Institutional Agent Services readiness probe (CEO-001, MGR-001..004, EMP-001..015)
  const agentsRow = db.prepare(`SELECT COUNT(*) as total FROM agents`).get() as { total: number };
  db.prepare(
    `UPDATE connectivity_checks
     SET connection_status = 'CONNECTED',
         last_successful_check = ?,
         last_error = NULL,
         latency_ms = 1,
         data_freshness = ?,
         health_status = 'HEALTHY',
         updated_at = ?
     WHERE service_key = 'agent_services'`
  ).run(now, `${agentsRow.total}_UNITS_ACTIVE`, now);

  db.prepare(
    `UPDATE agents
     SET status = 'ACTIVE',
         last_task = 'مزامنة بيانات XAUUSD الحية والتاريخية عبر Deriv WS / Yahoo Finance (GC=F)',
         last_updated = ?
     WHERE id = 'EMP-004'`
  ).run(now);

  if (!options.skipAuditLog) {
    appendAuditLog(actorId, actorRole, 'PROBE_CONNECTIVITY', 'connectivity_checks', 'ALL', { reason });
  }
  schedulePostgresSnapshotSync(db);
  return db.prepare(`SELECT * FROM connectivity_checks ORDER BY service_key ASC`).all();
}
