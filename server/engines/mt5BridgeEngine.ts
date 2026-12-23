/**
 * SUPREME GOLD AI INSTITUTION
 * Hybrid Account & Market Sync Gateway
 *
 * - XAUUSD live quotes and historical candles use the free multi-tier feed:
 *   1. Primary: Deriv WebSocket (frxXAUUSD via wss://ws.derivws.com/websockets/v3?app_id=1089)
 *   2. Secondary Fallback: Yahoo Finance (GC=F) + biquote.io
 *   Twelve Data calls are disabled completely to prevent daily quota errors.
 * - Optional MT5_BRIDGE_URL is used solely for read-only account balance sync when configured,
 *   with seamless fallback to the in-app Realistic Demo Account (ACC-PRIMARY).
 */
import { appendAuditLog, db } from '../db.ts';
import { markToMarketOpenPositions } from './demoTradingEngine.ts';
import {
  fetchFreeLiveGoldQuote,
  getStoredLatestGoldQuote,
  syncFreeGoldCandlesToDb,
} from './freeGoldFeedEngine.ts';

export interface Mt5AccountData {
  login: string | number | null;
  broker: string;
  currency: string;
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  marginLevel: number | null;
  leverage: number | null;
  floatingPnl: number;
  server: string | null;
  isDemo: boolean;
  asOf: string;
}

export interface Mt5QuoteData {
  symbol: string;
  bid: number;
  ask: number;
  spread: number;
  last: number;
  timestamp: string;
  latencyMs: number;
  source?: string;
}

export interface Mt5BridgeStatus {
  configured: boolean;
  source: 'SECRETS_ENV' | 'DB_SETTINGS' | 'FREE_FEED' | 'NONE';
  bridgeUrlMasked: string | null;
  connected: boolean;
  lastSuccessfulCheck: string | null;
  lastError: string | null;
  latencyMs: number | null;
  twelveDataConfigured: boolean;
  quoteSource: string;
  cachedAccount: Mt5AccountData | null;
  cachedQuote: Mt5QuoteData | null;
}

export class Mt5BridgeEngine {
  private cachedAccount: Mt5AccountData | null = null;
  private cachedQuote: Mt5QuoteData | null = null;
  private lastCheckIso: string | null = null;
  private lastError: string | null = null;
  private lastLatencyMs: number | null = null;

  public getEffectiveUrl(): { url: string; source: 'SECRETS_ENV' | 'DB_SETTINGS' | 'NONE' } {
    const envUrl = process.env.MT5_BRIDGE_URL?.trim();
    if (envUrl) {
      return { url: this.sanitizeUrl(envUrl), source: 'SECRETS_ENV' };
    }

    try {
      const row = db
        .prepare(`SELECT value_json FROM institution_settings WHERE key IN ('MT5_BRIDGE_URL', 'mt5_bridge_url')`)
        .get() as { value_json: string } | undefined;
      if (row?.value_json) {
        const parsed = JSON.parse(row.value_json);
        if (typeof parsed === 'string' && parsed.trim().length > 0) {
          return { url: this.sanitizeUrl(parsed.trim()), source: 'DB_SETTINGS' };
        }
      }
    } catch {
      // Fallback if settings query fails
    }

    return { url: '', source: 'NONE' };
  }

  public saveConfig(bridgeUrl: string, actorId = 'SYSTEM'): void {
    const clean = this.sanitizeUrl(bridgeUrl);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('MT5_BRIDGE_URL', ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(JSON.stringify(clean), actorId, now);

    this.lastError = null;
  }

  public sanitizeUrl(raw: string): string {
    let url = raw.trim();
    if (!url) return '';
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !/^https?:\/\//i.test(url)) {
      throw Object.assign(new Error('SSRF_BLOCKED: يُسمح ببروتوكول http أو https فقط لجسر MT5.'), { status: 400 });
    }
    if (!/^https?:\/\//i.test(url)) {
      url = `https://${url}`;
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw Object.assign(new Error('INVALID_MT5_BRIDGE_URL: صيغة رابط جسر MT5 غير صالحة.'), { status: 400 });
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw Object.assign(new Error('SSRF_BLOCKED: يُسمح ببروتوكول http أو https فقط لجسر MT5.'), { status: 400 });
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const blockedHosts = new Set([
      '169.254.169.254',
      'metadata.google.internal',
      'metadata.goog',
      '100.100.100.200',
    ]);
    if (blockedHosts.has(host) || host.startsWith('169.254.')) {
      throw Object.assign(new Error('SSRF_BLOCKED: تم حظر عنوان Metadata/Link-local غير الآمن.'), { status: 400 });
    }
    const allowEnvHosts = new Set(
      (process.env.MT5_BRIDGE_ALLOWED_HOSTS || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );
    const isLoopbackOrPrivate =
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80:');
    if (isLoopbackOrPrivate && !allowEnvHosts.has(host)) {
      throw Object.assign(new Error('SSRF_BLOCKED: تم حظر عنوان الشبكة الداخلية/المحلية غير المصرح به لجسر MT5.'), { status: 400 });
    }
    return parsed.toString().replace(/\/+$/, '');
  }

  public maskUrl(url: string): string {
    if (!url) return '';
    try {
      const parsed = new URL(url);
      const host = parsed.host;
      if (host.length <= 8) return `${parsed.protocol}//****`;
      const maskedHost = `${host.slice(0, 3)}...${host.slice(-4)}`;
      return `${parsed.protocol}//${maskedHost}${parsed.pathname !== '/' ? parsed.pathname : ''}`;
    } catch {
      return url.length > 8 ? `${url.slice(0, 4)}...${url.slice(-4)}` : '****';
    }
  }

  private loadOrInitLocalDemoAccount(): Mt5AccountData {
    const now = new Date().toISOString();
    let row = db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as
      | {
          id: string;
          label: string;
          account_type: string;
          broker_name: string | null;
          currency: string;
          balance: number | null;
          equity: number | null;
          used_margin: number | null;
          available_margin: number | null;
          margin_level: number | null;
          daily_pnl: number | null;
          connection_status: string;
          is_demo: number;
          updated_at: string;
        }
      | undefined;

    if (!row || row.connection_status === 'NOT_CONNECTED' || row.balance === null) {
      db.prepare(
        `INSERT INTO accounts (
           id, label, account_type, broker_name, currency, balance, equity,
           used_margin, available_margin, margin_level, daily_pnl, current_drawdown, max_drawdown,
           connection_status, is_demo, updated_at
         ) VALUES (
           'ACC-PRIMARY',
           'حساب تداول تجريبي واقعي (XAUUSD · Live Spot)',
           'DEMO_FREE_FEED',
           'SUPREME GOLD DEMO DESK (Deriv / Yahoo+Biquote)',
           'USD',
           10000,
           10000,
           0,
           10000,
           NULL,
           0,
           0,
           0,
           'DEMO_ACTIVE',
           1,
           ?
         )
         ON CONFLICT(id) DO UPDATE SET
           label = excluded.label,
           account_type = excluded.account_type,
           broker_name = excluded.broker_name,
           currency = excluded.currency,
           balance = COALESCE(accounts.balance, 10000),
           equity = COALESCE(accounts.equity, COALESCE(accounts.balance, 10000)),
           used_margin = COALESCE(accounts.used_margin, 0),
           available_margin = COALESCE(accounts.available_margin, COALESCE(accounts.balance, 10000)),
           daily_pnl = COALESCE(accounts.daily_pnl, 0),
           connection_status = 'DEMO_ACTIVE',
           is_demo = 1,
           updated_at = excluded.updated_at`
      ).run(now);

      row = db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as typeof row;
    }

    const balance = Number(row?.balance ?? 10000);
    const equity = Number(row?.equity ?? balance);
    const margin = Number(row?.used_margin ?? 0);
    const freeMargin = Number(row?.available_margin ?? Math.max(0, equity - margin));

    const demoData: Mt5AccountData = {
      login: 'DEMO-LOCAL-01',
      broker: row?.broker_name || 'SUPREME GOLD DEMO DESK (Deriv / Yahoo+Biquote)',
      currency: row?.currency || 'USD',
      balance: Number(balance.toFixed(2)),
      equity: Number(equity.toFixed(2)),
      margin: Number(margin.toFixed(2)),
      freeMargin: Number(freeMargin.toFixed(2)),
      marginLevel: row?.margin_level ?? (margin > 0 ? Number(((equity / margin) * 100).toFixed(2)) : null),
      leverage: 100,
      floatingPnl: Number((equity - balance).toFixed(2)),
      server: 'Deriv-Yahoo-InApp-Demo',
      isDemo: true,
      asOf: row?.updated_at || now,
    };
    this.cachedAccount = demoData;
    return demoData;
  }

  public getStatus(): Mt5BridgeStatus {
    const { url, source } = this.getEffectiveUrl();
    const rawStored = getStoredLatestGoldQuote();
    const cachedQuote: Mt5QuoteData | null = this.cachedQuote
      ? this.cachedQuote
      : rawStored
        ? {
            symbol: rawStored.symbol,
            bid: rawStored.bid,
            ask: rawStored.ask,
            spread: rawStored.spread,
            last: rawStored.last,
            timestamp: rawStored.timestamp,
            latencyMs: rawStored.latencyMs,
            source: rawStored.dataSource,
          }
        : null;

    let acct = this.cachedAccount;
    if (!acct) {
      try {
        const dbAcct = db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as
          | {
              broker_name: string | null;
              currency: string;
              balance: number | null;
              equity: number | null;
              used_margin: number | null;
              available_margin: number | null;
              margin_level: number | null;
              is_demo: number;
              connection_status: string;
              updated_at: string;
            }
          | undefined;
        if (dbAcct && dbAcct.balance !== null && dbAcct.connection_status !== 'NOT_CONNECTED') {
          const bal = Number(dbAcct.balance);
          const eq = Number(dbAcct.equity ?? bal);
          const mar = Number(dbAcct.used_margin ?? 0);
          acct = {
            login: dbAcct.is_demo ? 'DEMO-LOCAL-01' : 'MT5-LINKED',
            broker: dbAcct.broker_name || 'SUPREME GOLD DEMO DESK',
            currency: dbAcct.currency || 'USD',
            balance: Number(bal.toFixed(2)),
            equity: Number(eq.toFixed(2)),
            margin: Number(mar.toFixed(2)),
            freeMargin: Number((dbAcct.available_margin ?? Math.max(0, eq - mar)).toFixed(2)),
            marginLevel: dbAcct.margin_level ?? null,
            leverage: 100,
            floatingPnl: Number((eq - bal).toFixed(2)),
            server: dbAcct.is_demo ? 'Deriv-Yahoo-InApp-Demo' : 'MT5-Bridge',
            isDemo: Boolean(dbAcct.is_demo),
            asOf: dbAcct.updated_at,
          };
        }
      } catch {
        // ignore
      }
    }

    const activeQuoteSource = cachedQuote?.source || 'Deriv WS (frxXAUUSD) -> Yahoo (GC=F) + biquote.io';
    return {
      configured: true,
      source: url ? source : 'FREE_FEED',
      bridgeUrlMasked: url ? this.maskUrl(url) : 'Deriv WS (frxXAUUSD) -> Yahoo (GC=F) + biquote.io',
      connected: (this.lastError === null && this.lastCheckIso !== null) || Boolean(cachedQuote),
      lastSuccessfulCheck: this.lastCheckIso || cachedQuote?.timestamp || null,
      lastError: this.lastError,
      latencyMs: this.lastLatencyMs ?? cachedQuote?.latencyMs ?? null,
      twelveDataConfigured: false,
      quoteSource: activeQuoteSource,
      cachedAccount: acct,
      cachedQuote,
    };
  }

  /**
   * Tests live connectivity via free multi-tier XAU/USD feed:
   * 1) Deriv WebSocket (frxXAUUSD public or DERIV_API_TOKEN)
   * 2) Yahoo Finance (GC=F) + biquote.io fallback
   */
  public async testConnection(): Promise<{ success: boolean; latencyMs: number; error?: string; provider?: string }> {
    try {
      const quote = await fetchFreeLiveGoldQuote(true);
      this.lastLatencyMs = quote.latencyMs;
      this.lastCheckIso = new Date().toISOString();
      this.lastError = null;
      this.cachedQuote = {
        symbol: 'XAUUSD',
        bid: quote.bid,
        ask: quote.ask,
        spread: quote.spread,
        last: quote.last,
        timestamp: quote.timestamp,
        latencyMs: quote.latencyMs,
        source: quote.dataSource,
      };
      this.updateConnectivityRecord('CONNECTED', 'HEALTHY', quote.latencyMs, null);
      return { success: true, latencyMs: quote.latencyMs, provider: quote.dataSource };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'تعذر الاتصال بمصادر أسعار الذهب الحية';
      this.lastError = errMsg;
      this.updateConnectivityRecord('DISCONNECTED', 'DEGRADED', 0, errMsg);
      return { success: false, latencyMs: 0, error: errMsg, provider: 'Deriv WS / Yahoo+Biquote' };
    }
  }

  /**
   * Fetches account balance from MT5 Bridge if configured, or synchronizes the local
   * Realistic Demo Account (ACC-PRIMARY) without requiring a Windows VPS.
   */
  public async fetchAccountInfo(actorId = 'SYSTEM', actorRole = 'OPERATOR'): Promise<{
    success: boolean;
    account?: Mt5AccountData;
    accountSource?: 'MT5_BRIDGE' | 'LOCAL_DEMO_LEDGER';
    error?: string;
    raw?: unknown;
  }> {
    const { url } = this.getEffectiveUrl();
    if (!url) {
      const demo = this.loadOrInitLocalDemoAccount();
      return { success: true, account: demo, accountSource: 'LOCAL_DEMO_LEDGER' };
    }

    const candidateEndpoints = [
      `${url}/account`,
      `${url}/balance`,
      `${url}/api/account`,
      `${url}/account-info`,
    ];

    const start = Date.now();
    let accountData: Mt5AccountData | null = null;
    let rawPayload: unknown = null;

    for (const endpoint of candidateEndpoints) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const res = await fetch(endpoint, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (!res.ok) continue;

        const json = (await res.json()) as Record<string, unknown>;
        rawPayload = json;
        const data = (json.account || json.data || json.result || json) as Record<string, unknown>;
        const balance = Number(data.balance ?? data.equity ?? data.wallet_balance);
        if (!Number.isNaN(balance) && balance >= 0) {
          const equity = Number(data.equity ?? balance);
          const margin = Number(data.margin ?? data.used_margin ?? 0);
          const freeMargin = Number(data.free_margin ?? data.available_margin ?? Math.max(0, equity - margin));
          const marginLevel =
            data.margin_level !== undefined ? Number(data.margin_level) : margin > 0 ? (equity / margin) * 100 : null;
          const broker = String(data.broker || data.company || data.broker_name || data.server || 'MetaTrader 5 Bridge');
          const currency = String(data.currency || 'USD').toUpperCase();
          const login = (data.login || data.account_number || data.loginid || null) as string | number | null;
          const leverage = data.leverage !== undefined ? Number(data.leverage) : null;
          const floatingPnl = Number(data.floating_pnl ?? data.profit ?? data.floatingPnl ?? equity - balance);
          const isDemo = Boolean(data.is_demo ?? data.demo ?? broker.toLowerCase().includes('demo'));

          accountData = {
            login,
            broker,
            currency,
            balance: Number(balance.toFixed(2)),
            equity: Number(equity.toFixed(2)),
            margin: Number(margin.toFixed(2)),
            freeMargin: Number(freeMargin.toFixed(2)),
            marginLevel: marginLevel !== null ? Number(marginLevel.toFixed(2)) : null,
            leverage,
            floatingPnl: Number(floatingPnl.toFixed(2)),
            server: data.server ? String(data.server) : null,
            isDemo,
            asOf: new Date().toISOString(),
          };
          break;
        }
      } catch {
        // Fallback to local realistic demo account if external bridge is unreachable
      }
    }

    if (!accountData) {
      const demo = this.loadOrInitLocalDemoAccount();
      return { success: true, account: demo, accountSource: 'LOCAL_DEMO_LEDGER' };
    }

    const latencyMs = Date.now() - start;
    this.cachedAccount = accountData;
    this.lastCheckIso = accountData.asOf;
    this.lastLatencyMs = latencyMs;
    this.lastError = null;

    const now = accountData.asOf;
    const currentDrawdown =
      accountData.balance > 0 && accountData.equity < accountData.balance
        ? Number((((accountData.balance - accountData.equity) / accountData.balance) * 100).toFixed(2))
        : 0;

    db.prepare(
      `UPDATE accounts SET
        label = ?,
        account_type = ?,
        broker_name = ?,
        currency = ?,
        balance = ?,
        equity = ?,
        available_margin = ?,
        used_margin = ?,
        margin_level = ?,
        daily_pnl = ?,
        current_drawdown = ?,
        max_drawdown = MAX(COALESCE(max_drawdown, 0), ?),
        connection_status = 'CONNECTED',
        is_demo = ?,
        updated_at = ?
      WHERE id = 'ACC-PRIMARY'`
    ).run(
      `حساب MT5 (${accountData.broker})`,
      accountData.isDemo ? 'MT5_DEMO' : 'MT5_LIVE',
      accountData.broker,
      accountData.currency,
      accountData.balance,
      accountData.equity,
      accountData.freeMargin,
      accountData.margin,
      accountData.marginLevel,
      accountData.floatingPnl,
      currentDrawdown,
      currentDrawdown,
      accountData.isDemo ? 1 : 0,
      now
    );

    this.updateConnectivityRecord('CONNECTED', 'HEALTHY', latencyMs, null);

    appendAuditLog(actorId, actorRole, 'MT5_SYNC_BALANCE', 'accounts', 'ACC-PRIMARY', {
      balance: accountData.balance,
      equity: accountData.equity,
      currency: accountData.currency,
      broker: accountData.broker,
      latencyMs,
    });

    return { success: true, account: accountData, accountSource: 'MT5_BRIDGE', raw: rawPayload };
  }

  /**
   * Fetches real-time XAUUSD quote from Deriv WS (frxXAUUSD) or Yahoo (GC=F) + biquote.io fallback.
   * NEVER sends /price requests to MT5_BRIDGE_URL and NEVER calls Twelve Data.
   */
  public async fetchGoldQuote(symbol = 'XAUUSD', actorId = 'SYSTEM', actorRole = 'OPERATOR'): Promise<{
    success: boolean;
    quote?: Mt5QuoteData;
    error?: string;
  }> {
    try {
      const liveQuote = await fetchFreeLiveGoldQuote(true);
      const quoteData: Mt5QuoteData = {
        symbol: symbol.toUpperCase(),
        bid: liveQuote.bid,
        ask: liveQuote.ask,
        spread: liveQuote.spread,
        last: liveQuote.last,
        timestamp: liveQuote.timestamp,
        latencyMs: liveQuote.latencyMs,
        source: liveQuote.dataSource,
      };

      this.cachedQuote = quoteData;
      this.lastCheckIso = new Date().toISOString();
      this.lastLatencyMs = liveQuote.latencyMs;
      this.lastError = null;

      this.updateConnectivityRecord('CONNECTED', 'HEALTHY', liveQuote.latencyMs, null);

      try {
        markToMarketOpenPositions(liveQuote, actorId, actorId, actorRole);
      } catch {
        // Non-fatal if demo ledger is not initialized
      }

      appendAuditLog(actorId, actorRole, 'FREE_FEED_SYNC_PRICE', 'market_data', symbol, {
        provider: liveQuote.dataSource,
        keySource: liveQuote.keySource,
        bid: quoteData.bid,
        ask: quoteData.ask,
        spread: quoteData.spread,
        latencyMs: liveQuote.latencyMs,
      });

      return { success: true, quote: quoteData };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'تعذر جلب سعر XAUUSD من المصادر الحية';
      this.lastError = errMsg;
      return { success: false, error: errMsg };
    }
  }

  /**
   * Full Sync ("مزامنة شاملة (الرصيد والأسعار)"):
   * 1. Fetches live XAU/USD quote from Deriv WS -> Yahoo+Biquote fallback (auto-exits OFFLINE_MODE).
   * 2. Syncs historical M15 candles into SQLite.
   * 3. Reads MT5 account balance if available or refreshes local Demo Account ledger cleanly.
   */
  public async syncAll(actorId = 'SYSTEM', actorRole = 'OPERATOR'): Promise<{
    success: boolean;
    account?: Mt5AccountData;
    accountSource?: 'MT5_BRIDGE' | 'LOCAL_DEMO_LEDGER';
    quote?: Mt5QuoteData;
    candlesImported: number;
    quoteSource: string;
    offlineBuildMode: boolean;
    errors: string[];
    asOf: string;
  }> {
    const errors: string[] = [];
    const [acctRes, quoteRes, histRes] = await Promise.allSettled([
      this.fetchAccountInfo(actorId, actorRole),
      this.fetchGoldQuote('XAUUSD', actorId, actorRole),
      syncFreeGoldCandlesToDb('M15', 180),
    ]);

    let account: Mt5AccountData | undefined;
    let accountSource: 'MT5_BRIDGE' | 'LOCAL_DEMO_LEDGER' | undefined;
    let quote: Mt5QuoteData | undefined;
    let candlesImported = 0;
    let histSource = '';

    if (acctRes.status === 'fulfilled') {
      account = acctRes.value.account;
      accountSource = acctRes.value.accountSource;
      if (!acctRes.value.success && acctRes.value.error) {
        errors.push(acctRes.value.error);
      }
    } else {
      account = this.loadOrInitLocalDemoAccount();
      accountSource = 'LOCAL_DEMO_LEDGER';
    }

    if (quoteRes.status === 'fulfilled') {
      if (quoteRes.value.success && quoteRes.value.quote) {
        quote = quoteRes.value.quote;
      } else if (quoteRes.value.error) {
        errors.push(quoteRes.value.error);
      }
    } else {
      errors.push(`Live Quote Exception: ${quoteRes.reason}`);
    }

    if (histRes.status === 'fulfilled') {
      if (histRes.value.connected) {
        candlesImported = histRes.value.candlesImported;
        histSource = histRes.value.dataSource;
      } else if (histRes.value.error && !quote) {
        errors.push(histRes.value.error);
      }
    }

    if (accountSource === 'LOCAL_DEMO_LEDGER') {
      account = this.loadOrInitLocalDemoAccount();
    }

    return {
      success: Boolean(quote),
      account,
      accountSource,
      quote,
      candlesImported,
      quoteSource: quote?.source || histSource || 'Deriv WS (frxXAUUSD) / Yahoo+Biquote',
      offlineBuildMode: false,
      errors,
      asOf: new Date().toISOString(),
    };
  }

  private updateConnectivityRecord(status: string, health: string, latencyMs: number, err: string | null): void {
    try {
      const now = new Date().toISOString();
      const mt5Configured = Boolean(this.getEffectiveUrl().url);
      if (!mt5Configured) {
        db.prepare(
          `INSERT INTO connectivity_checks (service_key, service_name, connection_status, last_successful_check, last_error, latency_ms, data_freshness, health_status, updated_at)
           VALUES ('mt5_bridge', 'MT5 Bridge (Disabled / Not Required)', 'DISABLED', NULL, NULL, 0, 'NOT_REQUIRED_EXCLUDED', 'DISABLED', ?)
           ON CONFLICT(service_key) DO UPDATE SET
             service_name = 'MT5 Bridge (Disabled / Not Required)',
             connection_status = 'DISABLED',
             last_error = NULL,
             latency_ms = 0,
             data_freshness = 'NOT_REQUIRED_EXCLUDED',
             health_status = 'DISABLED',
             updated_at = excluded.updated_at`
        ).run(now);
        return;
      }
      db.prepare(
        `INSERT INTO connectivity_checks (service_key, service_name, connection_status, last_successful_check, last_error, latency_ms, data_freshness, health_status, updated_at)
         VALUES ('mt5_bridge', 'MetaTrader 5 Bridge REST API', ?, ?, ?, ?, 'MT5_BRIDGE_CONFIGURED', ?, ?)
         ON CONFLICT(service_key) DO UPDATE SET
           service_name = excluded.service_name,
           connection_status = excluded.connection_status,
           last_successful_check = CASE WHEN excluded.connection_status = 'CONNECTED' THEN excluded.updated_at ELSE last_successful_check END,
           last_error = excluded.last_error,
           latency_ms = excluded.latency_ms,
           data_freshness = excluded.data_freshness,
           health_status = excluded.health_status,
           updated_at = excluded.updated_at`
      ).run(status, status === 'CONNECTED' ? now : null, err, latencyMs, health, now);
    } catch {
      // Best-effort database update
    }
  }
}

export const mt5BridgeEngine = new Mt5BridgeEngine();
