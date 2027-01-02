import { appendAuditLog, db } from '../db.ts';
import { isOfflineBuildMode } from '../offlineMode.ts';
import { schedulePostgresSnapshotSync } from '../persistence/postgresStore.ts';
import { probeEmp008SourceAdapter, syncEmp008EconomicCalendar } from '../../EMP_008_NEWS/backend/adapters/sourceAdapters.ts';
import { ingestPublicLiveObservations } from '../../EMP_009/src/adapters/macroAdapters.ts';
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

  // 4. Deriv API public market quote & Broker Gateway governance-aware probe
  const brokerModeRow = db
    .prepare(`SELECT value_json FROM institution_settings WHERE key = 'broker_mode'`)
    .get() as { value_json: string } | undefined;
  let brokerMode = 'DISABLED_NO_LIVE_TRADING';
  if (brokerModeRow?.value_json) {
    try {
      brokerMode = String(JSON.parse(brokerModeRow.value_json) || 'DISABLED_NO_LIVE_TRADING').toUpperCase();
    } catch {
      brokerMode = String(brokerModeRow.value_json).toUpperCase();
    }
  }
  const brokerDisabledByGovernance = brokerMode === 'DISABLED_NO_LIVE_TRADING';
  const derivToken = derivEngine.getEffectiveToken();

  if (!brokerDisabledByGovernance && derivToken) {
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
    const brokerUrlEnv = process.env.BROKER_API_URL?.trim() || '';
    const isLegacyBrokerEndpoint = derivEngine.isLegacyRetiredWsUrl(
      brokerUrlEnv || derivEngine.getEffectiveWsUrl()
    );
    if (brokerDisabledByGovernance) {
      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'DISABLED',
             last_successful_check = NULL,
             last_error = ?,
             latency_ms = 0,
             data_freshness = ?,
             health_status = 'DISABLED',
             updated_at = ?
         WHERE service_key = 'broker_api'`
      ).run(
        isLegacyBrokerEndpoint
          ? 'الوسيط معطّل وفق الحوكمة (broker_mode=DISABLED_NO_LIVE_TRADING)؛ الرابط القديم ws.derivws.com متقاعد (Cloudflare HTTP 530)'
          : 'الوسيط معطّل وفق الحوكمة (broker_mode=DISABLED_NO_LIVE_TRADING)',
        isLegacyBrokerEndpoint ? 'BROKER_DISABLED_LEGACY_URL' : 'BROKER_DISABLED_NO_LIVE_TRADING',
        now
      );
    } else if (!brokerUrlEnv) {
      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'NOT_CONFIGURED',
             last_successful_check = NULL,
             last_error = 'متغير DERIV_API_TOKEN أو BROKER_API_URL غير مهيأ في الإعدادات',
             latency_ms = 0,
             data_freshness = 'BROKER_NOT_CONFIGURED',
             health_status = 'UNCONFIGURED',
             updated_at = ?
         WHERE service_key = 'broker_api'`
      ).run(now);
    }
  }

  // 5. MT5 Bridge stays strictly NOT_CONFIGURED (if URL unset) or DISABLED (if broker disabled / token unset)
  // Never falsely stamp free gold feed results as mt5_bridge CONNECTED, and never open an unauthorized MT5 connection.
  const mt5Configured = Boolean(mt5BridgeEngine.getEffectiveUrl().url);
  const mt5TokenConfigured = Boolean(process.env.MT5_BRIDGE_TOKEN?.trim());
  if (!mt5Configured) {
    db.prepare(
      `UPDATE connectivity_checks
       SET service_name = 'MetaTrader 5 Bridge REST API',
           connection_status = 'NOT_CONFIGURED',
           last_successful_check = NULL,
           last_error = 'MT5_BRIDGE_URL غير مهيأ',
           latency_ms = 0,
           data_freshness = 'MT5_BRIDGE_NOT_CONFIGURED',
           health_status = 'UNCONFIGURED',
           updated_at = ?
       WHERE service_key = 'mt5_bridge'`
    ).run(now);
  } else if (brokerDisabledByGovernance || !mt5TokenConfigured) {
    const reason = brokerDisabledByGovernance
      ? 'broker_mode=DISABLED_NO_LIVE_TRADING'
      : 'MT5_BRIDGE_TOKEN غير مهيأ';
    db.prepare(
      `UPDATE connectivity_checks
       SET service_name = 'MetaTrader 5 Bridge REST API',
           connection_status = 'DISABLED',
           last_successful_check = NULL,
           last_error = ?,
           latency_ms = 0,
           data_freshness = 'MT5_BRIDGE_DISABLED',
           health_status = 'DISABLED',
           updated_at = ?
       WHERE service_key = 'mt5_bridge'`
    ).run(`MT5 معطّل (${reason})؛ لم يتم إجراء اتصال خارجي أو التحقق من جسر MT5.`, now);
  } else {
    await mt5BridgeEngine.testConnection().catch(() => null);
  }

  // 6. Economic Calendar & Macro Feed probe (Yahoo DXY + ^TNX + US Treasury FiscalData sorted newest-first)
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
      fetch('https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?sort=-record_date&page[size]=3', {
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
        `UPDATE agents
         SET status = 'ACTIVE',
             implementation_status = 'IMPLEMENTED',
             last_task = ?,
             last_updated = ?
         WHERE id = 'EMP-009'`
      ).run(`[CONNECTIVITY_PROBE] رصد مؤشر DXY (${dxyVal ?? '—'}) وعوائد US10Y (${tnxVal ?? '—'}%) حياً`, now);
    } else {
      throw new Error('تعذر جلب بيانات الماكرو من المصادر الحية');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'فشل فحص تغذية الماكرو';
    console.warn('[ConnectivityProbe] Macro DXY/US10Y probe warning:', msg);
  }

  // 6b. Real Economic Calendar API probe (strictly reflects EMP-008 official calendar sync — never DXY/US10Y!)
  const calStart = Date.now();
  try {
    const calSync = await syncEmp008EconomicCalendar({
      triggerSource: 'CONNECTIVITY_PROBE',
      actorId,
      actorRole,
    });
    const calLatency = Date.now() - calStart;
    if (calSync.ok) {
      const freshnessTag =
        calSync.providerId === 'FOREX_FACTORY_FREE'
          ? `FOREX_FACTORY_FREE_${calSync.cached ? 'CACHED' : 'LIVE'} (${calSync.eventsSynced} events${calSync.coverageStartUtc ? ` · ${calSync.coverageStartUtc.slice(0, 10)}..${calSync.coverageEndUtc?.slice(0, 10)}` : ''})`
          : `OFFICIAL_CALENDAR_LIVE (${calSync.eventsSynced} events)`;
      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'CONNECTED',
             last_successful_check = ?,
             last_error = NULL,
             latency_ms = ?,
             data_freshness = ?,
             health_status = 'HEALTHY',
             updated_at = ?
         WHERE service_key = 'economic_calendar_api'`
      ).run(
        calSync.lastSuccessAt ?? now,
        calLatency,
        freshnessTag,
        now
      );
    } else if (calSync.status === 'MISSING_CREDENTIALS') {
      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'NOT_CONFIGURED',
             last_error = ?,
             latency_ms = ?,
             data_freshness = 'MISSING_API_CREDENTIALS',
             health_status = 'DEGRADED',
             updated_at = ?
         WHERE service_key = 'economic_calendar_api'`
      ).run(
        calSync.error || 'EMP008_NEWS_API_URL / EMP008_NEWS_API_KEY غير مهيأة في الخادم — التقويم الاقتصادي الحقيقي غير متصل.',
        calLatency,
        now
      );
    } else if (calSync.status === 'OFFLINE_BLOCKED') {
      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'OFFLINE',
             last_error = ?,
             latency_ms = ?,
             data_freshness = 'OFFLINE_BUILD_MODE',
             health_status = 'DEGRADED',
             updated_at = ?
         WHERE service_key = 'economic_calendar_api'`
      ).run(calSync.error || 'تم منع جلب التقويم الاقتصادي لأن OFFLINE_BUILD_MODE مفعّل.', calLatency, now);
    } else {
      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'ERROR',
             last_error = ?,
             latency_ms = ?,
             data_freshness = 'SYNC_FAILED',
             health_status = 'DEGRADED',
             updated_at = ?
         WHERE service_key = 'economic_calendar_api'`
      ).run(calSync.error || 'فشل جلب التقويم الاقتصادي الحقيقي.', calLatency, now);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'فشل فحص التقويم الاقتصادي الحقيقي';
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'ERROR',
           last_error = ?,
           latency_ms = ?,
           data_freshness = 'SYNC_FAILED',
           health_status = 'DEGRADED',
           updated_at = ?
       WHERE service_key = 'economic_calendar_api'`
    ).run(msg, Date.now() - calStart, now);
  }

  // 7. Institutional News & Official Release Feeds probe (EMP-008: FED, CFTC, US_TREASURY, WORLD_BANK, IMF, LICENSED_XAUUSD_PROVIDER)
  const newsStart = Date.now();
  try {
    const emp008Probes = await Promise.allSettled([
      probeEmp008SourceAdapter('FED', actorId, actorRole),
      probeEmp008SourceAdapter('CFTC', actorId, actorRole),
      probeEmp008SourceAdapter('US_TREASURY', actorId, actorRole),
      probeEmp008SourceAdapter('WORLD_BANK', actorId, actorRole),
      probeEmp008SourceAdapter('IMF', actorId, actorRole),
      probeEmp008SourceAdapter('LICENSED_XAUUSD_PROVIDER', actorId, actorRole),
    ]);
    const outcomes = emp008Probes
      .filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof probeEmp008SourceAdapter>>> => r.status === 'fulfilled')
      .map((r) => r.value);
    const liveSources = outcomes.filter((o) => o.evaluatedStatus === 'CONNECTED');
    const newsLatency = Date.now() - newsStart;

    // Also run EMP-009 live public observation ingestion so real non-demo macro rows flow into EMP-009 automatically
    const emp009Sync = await ingestPublicLiveObservations(actorId, actorRole).catch(() => null);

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
        'تغذية البيانات الرسمية النشطة من المصادر الحكومية والعالمية المعتمدة.',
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
      ).run(`[CONNECTIVITY_PROBE] تغطية الأخبار والجلسات متصلة (${liveSources.map((s) => s.providerId).join(', ')})`, now);

      if (emp009Sync && emp009Sync.syncedSources.length > 0) {
        db.prepare(
          `UPDATE agents
           SET status = 'ACTIVE',
               implementation_status = 'IMPLEMENTED',
               last_task = ?,
               last_updated = ?
           WHERE id = 'EMP-009'`
        ).run(
          `[CONNECTIVITY_PROBE] مزامنة حية EMP-009: ${emp009Sync.syncedSources.join(', ')} (+${emp009Sync.ingestedObservations.length} رصد حقيقي)`,
          now
        );
      }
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

  // 8. Honest internal readiness probes for message_queue, monitoring_service, and agent_services metadata
  // NOTE: Do NOT overwrite agent_services connection_status/health_status/latency_ms — preserve real probeGeminiConnectivity() result!
  const mqStart = Date.now();
  try {
    const hasOutbox = Boolean(
      db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pg_mind_sync_outbox'`).get()
    );
    const hasDlq = Boolean(
      db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dead_letter_queue'`).get()
    );
    const outboxPending = hasOutbox
      ? (db.prepare(`SELECT COUNT(*) as c FROM pg_mind_sync_outbox WHERE status = 'PENDING'`).get() as { c: number }).c
      : 0;
    const dlqCount = hasDlq
      ? (db.prepare(`SELECT COUNT(*) as c FROM dead_letter_queue`).get() as { c: number }).c
      : 0;
    const mqLatency = Date.now() - mqStart;
    const mqStatus = dlqCount > 100 || outboxPending > 5000 ? 'DEGRADED' : 'HEALTHY';
    const freshness = hasOutbox
      ? `OUTBOX_PENDING=${outboxPending}|DLQ=${dlqCount}`
      : `OUTBOX_UNINITIALIZED|DLQ=${dlqCount}`;
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'CONNECTED',
           last_successful_check = ?,
           last_error = NULL,
           latency_ms = ?,
           data_freshness = ?,
           health_status = ?,
           updated_at = ?
       WHERE service_key = 'message_queue'`
    ).run(now, mqLatency, freshness, mqStatus, now);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'فشل فحص طابور الرسائل';
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'ERROR', last_error = ?, latency_ms = ?, health_status = 'DEGRADED', updated_at = ?
       WHERE service_key = 'message_queue'`
    ).run(msg, Date.now() - mqStart, now);
  }

  const monStart = Date.now();
  try {
    const agentCounts = db
      .prepare(`SELECT status, COUNT(*) as c FROM agents GROUP BY status`)
      .all() as Array<{ status: string; c: number }>;
    const totalUnits = agentCounts.reduce((s, r) => s + r.c, 0);
    const activeUnits = agentCounts.find((r) => r.status === 'ACTIVE')?.c ?? 0;
    const idleUnits = agentCounts.find((r) => r.status === 'IDLE')?.c ?? 0;
    const degradedUnits = agentCounts.find((r) => r.status === 'DEGRADED')?.c ?? 0;
    const errorUnits = agentCounts.find((r) => r.status === 'ERROR')?.c ?? 0;
    const latestEvent = db
      .prepare(`SELECT COUNT(*) as c FROM system_events WHERE severity IN ('CRITICAL', 'ERROR') AND created_at >= ?`)
      .get(new Date(Date.now() - 60 * 60 * 1000).toISOString()) as { c: number };
    const monLatency = Date.now() - monStart;
    const monHealth = errorUnits > 0 ? 'DEGRADED' : latestEvent.c > 0 ? 'WARNING' : 'HEALTHY';
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'CONNECTED',
           last_successful_check = ?,
           last_error = NULL,
           latency_ms = ?,
           data_freshness = ?,
           health_status = ?,
           updated_at = ?
       WHERE service_key = 'monitoring_service'`
    ).run(
      now,
      monLatency,
      `AGENTS_ACTIVE=${activeUnits}/${totalUnits}|IDLE=${idleUnits}|DEGRADED=${degradedUnits}|ERR_1H=${latestEvent.c}`,
      monHealth,
      now
    );

    // Enrich agent_services freshness with truthful unit count WITHOUT altering real Gemini connection_status/health_status/latency_ms
    const svcRow = db
      .prepare(`SELECT connection_status, data_freshness FROM connectivity_checks WHERE service_key = 'agent_services'`)
      .get() as { connection_status?: string; data_freshness?: string | null } | undefined;
    if (svcRow) {
      const baseFreshness = String(svcRow.data_freshness || 'UNKNOWN').split('|UNITS=')[0];
      db.prepare(
        `UPDATE connectivity_checks
         SET data_freshness = ?, updated_at = ?
         WHERE service_key = 'agent_services'`
      ).run(`${baseFreshness}|UNITS=${activeUnits}/${totalUnits}`, now);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'فشل فحص خدمة المراقبة';
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'ERROR', last_error = ?, latency_ms = ?, health_status = 'DEGRADED', updated_at = ?
       WHERE service_key = 'monitoring_service'`
    ).run(msg, Date.now() - monStart, now);
  }

  // NOTE: EMP-004 status is updated strictly by its own engine (group1LiveTelemetry / autonomousLoopEngine),
  // never stamped ACTIVE blindly during a connectivity probe.

  if (!options.skipAuditLog) {
    appendAuditLog(actorId, actorRole, 'PROBE_CONNECTIVITY', 'connectivity_checks', 'ALL', { reason });
  }
  schedulePostgresSnapshotSync(db);
  return db.prepare(`SELECT * FROM connectivity_checks ORDER BY service_key ASC`).all();
}
