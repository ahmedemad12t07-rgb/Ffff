/**
 * SUPREME GOLD AI INSTITUTION
 * Hybrid Account & Market Sync Gateway
 *
 * - XAUUSD live quotes and historical candles are sourced directly from Twelve Data
 *   (via TWELVE_DATA_API_KEY). Legacy MT5_BRIDGE_URL /price requests are disabled
 *   to eliminate HTTP 404 errors when running without a Windows VPS.
 * - Optional MT5_BRIDGE_URL is used solely for read-only account balance sync when configured,
 *   with seamless fallback to the in-app Realistic Demo Account (ACC-PRIMARY).
 */
import { appendAuditLog, db } from '../db.ts';
import { markToMarketOpenPositions } from './demoTradingEngine.ts';
import {
  fetchTwelveDataLiveQuote,
  getStoredLatestGoldQuote,
  getTwelveDataKeyInfo,
  syncTwelveDataHistoricalToMarketDb,
} from './twelveDataEngine.ts';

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
  source: 'SECRETS_ENV' | 'DB_SETTINGS' | 'NONE';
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
    if (!/^https?:\/\//i.test(url)) {
      url = `http://${url}`;
    }
    return url.replace(/\/+$/, '');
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
           'حساب تداول تجريبي واقعي (XAUUSD · Twelve Data)',
           'DEMO_TWELVEDATA',
           'SUPREME GOLD DEMO DESK (Twelve Data Spot)',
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
      broker: row?.broker_name || 'SUPREME GOLD DEMO DESK (Twelve Data Spot)',
      currency: row?.currency || 'USD',
      balance: Number(balance.toFixed(2)),
      equity: Number(equity.toFixed(2)),
      margin: Number(margin.toFixed(2)),
      freeMargin: Number(freeMargin.toFixed(2)),
      marginLevel: row?.margin_level ?? (margin > 0 ? Number(((equity / margin) * 100).toFixed(2)) : null),
      leverage: 100,
      floatingPnl: Number((equity - balance).toFixed(2)),
      server: 'TwelveData-InApp-Demo',
      isDemo: true,
      asOf: row?.updated_at || now,
    };
    this.cachedAccount = demoData;
    return demoData;
  }

  public getStatus(): Mt5BridgeStatus {
    const { url, source } = this.getEffectiveUrl();
    const tdKey = getTwelveDataKeyInfo();
    const storedQuote = this.cachedQuote || getStoredLatestGoldQuote();
    const cachedQuote: Mt5QuoteData | null = storedQuote
      ? {
          symbol: storedQuote.symbol,
          bid: storedQuote.bid,
          ask: storedQuote.ask,
          spread: storedQuote.spread,
          last: storedQuote.last,
          timestamp: storedQuote.timestamp,
          latencyMs: storedQuote.latencyMs,
          source: 'Twelve Data (XAU/USD)',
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
            server: dbAcct.is_demo ? 'TwelveData-InApp-Demo' : 'MT5-Bridge',
            isDemo: Boolean(dbAcct.is_demo),
            asOf: dbAcct.updated_at,
          };
        }
      } catch {
        // ignore
      }
    }

    return {
      configured: tdKey.configured || url.length > 0,
      source: tdKey.configured ? 'SECRETS_ENV' : source,
      bridgeUrlMasked: tdKey.configured ? 'https://api.twelvedata.com (XAU/USD Live)' : url ? this.maskUrl(url) : null,
      connected: (this.lastError === null && this.lastCheckIso !== null) || Boolean(cachedQuote),
      lastSuccessfulCheck: this.lastCheckIso || cachedQuote?.timestamp || null,
      lastError: this.lastError,
      latencyMs: this.lastLatencyMs ?? cachedQuote?.latencyMs ?? null,
      twelveDataConfigured: tdKey.configured,
      quoteSource: 'Twelve Data (XAU/USD)',
      cachedAccount: acct,
      cachedQuote,
    };
  }

  /**
   * Tests live connectivity: prioritizes Twelve Data (TWELVE_DATA_API_KEY) and optionally probes MT5 Bridge health.
   */
  public async testConnection(): Promise<{ success: boolean; latencyMs: number; error?: string; provider?: string }> {
    const tdKey = getTwelveDataKeyInfo();
    if (tdKey.configured) {
      try {
        const quote = await fetchTwelveDataLiveQuote(true);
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
          source: 'Twelve Data (XAU/USD)',
        };
        this.updateConnectivityRecord('CONNECTED', 'HEALTHY', quote.latencyMs, null);
        return { success: true, latencyMs: quote.latencyMs, provider: 'Twelve Data (XAU/USD)' };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'تعذر الاتصال بـ Twelve Data';
        this.lastError = errMsg;
        return { success: false, latencyMs: 0, error: errMsg, provider: 'Twelve Data (XAU/USD)' };
      }
    }

    const { url } = this.getEffectiveUrl();
    if (!url) {
      this.lastError = 'متغير TWELVE_DATA_API_KEY غير مهيأ في الأسرار';
      this.updateConnectivityRecord('NOT_CONFIGURED', 'UNCONFIGURED', 0, this.lastError);
      return { success: false, latencyMs: 0, error: this.lastError };
    }

    const start = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const probeUrls = [`${url}/health`, `${url}/status`, `${url}/`];
      let reached = false;
      let lastStatus = 0;

      for (const pUrl of probeUrls) {
        try {
          const res = await fetch(pUrl, {
            method: 'GET',
            headers: { Accept: 'application/json, text/plain, */*' },
            signal: controller.signal,
          });
          lastStatus = res.status;
          if (res.ok || res.status === 401 || res.status === 403) {
            reached = true;
            break;
          }
        } catch {
          // try next
        }
      }
      clearTimeout(timer);
      const latencyMs = Date.now() - start;

      if (!reached) {
        throw new Error(`خادم جسر MT5 لا يستجيب (${this.maskUrl(url)}) - رمز الحالة: ${lastStatus || 'Unreachable'}`);
      }

      this.lastLatencyMs = latencyMs;
      this.lastCheckIso = new Date().toISOString();
      this.lastError = null;
      this.updateConnectivityRecord('CONNECTED', 'HEALTHY', latencyMs, null);
      return { success: true, latencyMs, provider: 'MT5 Bridge' };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const errMsg = err instanceof Error ? err.message : 'فشل الاتصال بجسر MT5';
      this.lastError = errMsg;
      this.lastLatencyMs = latencyMs;
      this.updateConnectivityRecord('DISCONNECTED', 'DEGRADED', latencyMs, errMsg);
      return { success: false, latencyMs, error: errMsg };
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
   * Fetches real-time XAUUSD quote directly from Twelve Data (TWELVE_DATA_API_KEY).
   * NEVER sends /price requests to MT5_BRIDGE_URL (prevents HTTP 404).
   */
  public async fetchGoldQuote(symbol = 'XAUUSD', actorId = 'SYSTEM', actorRole = 'OPERATOR'): Promise<{
    success: boolean;
    quote?: Mt5QuoteData;
    error?: string;
  }> {
    try {
      const tdQuote = await fetchTwelveDataLiveQuote(true);
      const quoteData: Mt5QuoteData = {
        symbol: symbol.toUpperCase(),
        bid: tdQuote.bid,
        ask: tdQuote.ask,
        spread: tdQuote.spread,
        last: tdQuote.last,
        timestamp: tdQuote.timestamp,
        latencyMs: tdQuote.latencyMs,
        source: tdQuote.dataSource,
      };

      this.cachedQuote = quoteData;
      this.lastCheckIso = new Date().toISOString();
      this.lastLatencyMs = tdQuote.latencyMs;
      this.lastError = null;

      this.updateConnectivityRecord('CONNECTED', 'HEALTHY', tdQuote.latencyMs, null);

      try {
        markToMarketOpenPositions(tdQuote, actorId, actorId, actorRole);
      } catch {
        // Non-fatal if demo ledger is not initialized
      }

      appendAuditLog(actorId, actorRole, 'TWELVEDATA_SYNC_PRICE', 'market_data', symbol, {
        provider: tdQuote.dataSource,
        keySource: tdQuote.keySource,
        bid: quoteData.bid,
        ask: quoteData.ask,
        spread: quoteData.spread,
        latencyMs: tdQuote.latencyMs,
      });

      return { success: true, quote: quoteData };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'تعذر جلب سعر XAUUSD من Twelve Data';
      this.lastError = errMsg;
      return { success: false, error: errMsg };
    }
  }

  /**
   * Full Sync ("مزامنة شاملة (الرصيد والأسعار)"):
   * 1. Fetches live XAU/USD quote from Twelve Data (auto-exits OFFLINE_MODE).
   * 2. Syncs historical M15 candles from Twelve Data into SQLite.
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
      syncTwelveDataHistoricalToMarketDb('M15', 180),
    ]);

    let account: Mt5AccountData | undefined;
    let accountSource: 'MT5_BRIDGE' | 'LOCAL_DEMO_LEDGER' | undefined;
    let quote: Mt5QuoteData | undefined;
    let candlesImported = 0;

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
      errors.push(`Twelve Data Quote Exception: ${quoteRes.reason}`);
    }

    if (histRes.status === 'fulfilled') {
      if (histRes.value.connected) {
        candlesImported = histRes.value.candlesImported;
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
      quoteSource: 'Twelve Data (XAU/USD)',
      offlineBuildMode: false,
      errors,
      asOf: new Date().toISOString(),
    };
  }

  private updateConnectivityRecord(status: string, health: string, latencyMs: number, err: string | null): void {
    try {
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO connectivity_checks (service_key, service_name, connection_status, last_successful_check, last_error, latency_ms, data_freshness, health_status, updated_at)
         VALUES ('mt5_bridge', 'Twelve Data Quote & Demo Ledger Gateway', ?, ?, ?, ?, 'TWELVE_DATA_LIVE', ?, ?)
         ON CONFLICT(service_key) DO UPDATE SET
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
