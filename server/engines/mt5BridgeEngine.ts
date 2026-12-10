/**
 * SUPREME GOLD AI INSTITUTION
 * MT5 Bridge Integration Engine
 *
 * Reads MT5_BRIDGE_URL from server secrets (process.env.MT5_BRIDGE_URL)
 * or institutional settings, connects to the external MetaTrader 5 Bridge,
 * and fetches real-time Account Balance & XAUUSD Market Quotes.
 */
import { appendAuditLog, db } from '../db.ts';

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
}

export interface Mt5BridgeStatus {
  configured: boolean;
  source: 'SECRETS_ENV' | 'DB_SETTINGS' | 'NONE';
  bridgeUrlMasked: string | null;
  connected: boolean;
  lastSuccessfulCheck: string | null;
  lastError: string | null;
  latencyMs: number | null;
  cachedAccount: Mt5AccountData | null;
  cachedQuote: Mt5QuoteData | null;
}

export class Mt5BridgeEngine {
  private cachedAccount: Mt5AccountData | null = null;
  private cachedQuote: Mt5QuoteData | null = null;
  private lastCheckIso: string | null = null;
  private lastError: string | null = null;
  private lastLatencyMs: number | null = null;

  /**
   * Retrieves the effective MT5_BRIDGE_URL.
   * Priority: process.env.MT5_BRIDGE_URL (AI Studio Secrets) -> institution_settings['MT5_BRIDGE_URL'].
   */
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

  /**
   * Persists MT5_BRIDGE_URL in institution settings as an alternative or fallback.
   */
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

  public getStatus(): Mt5BridgeStatus {
    const { url, source } = this.getEffectiveUrl();
    return {
      configured: url.length > 0,
      source,
      bridgeUrlMasked: url ? this.maskUrl(url) : null,
      connected: this.lastError === null && this.lastCheckIso !== null,
      lastSuccessfulCheck: this.lastCheckIso,
      lastError: this.lastError,
      latencyMs: this.lastLatencyMs,
      cachedAccount: this.cachedAccount,
      cachedQuote: this.cachedQuote,
    };
  }

  /**
   * Pings the MT5 Bridge to measure latency and test reachability.
   */
  public async testConnection(): Promise<{ success: boolean; latencyMs: number; error?: string }> {
    const { url } = this.getEffectiveUrl();
    if (!url) {
      this.lastError = 'متغير MT5_BRIDGE_URL غير مهيأ في الأسرار (process.env.MT5_BRIDGE_URL)';
      this.updateConnectivityRecord('NOT_CONFIGURED', 'UNCONFIGURED', 0, this.lastError);
      return { success: false, latencyMs: 0, error: this.lastError };
    }

    const start = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);

      // Try pinging health, status, or root
      const probeUrls = [`${url}/health`, `${url}/status`, `${url}/ping`, `${url}/`];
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
          if (res.ok || res.status === 404 || res.status === 401 || res.status === 403) {
            reached = true;
            break;
          }
        } catch {
          // Try next probe URL
        }
      }

      clearTimeout(timer);
      const latencyMs = Date.now() - start;

      if (!reached) {
        throw new Error(`خادم جسر MT5 لا يستجيب على الرابط (${this.maskUrl(url)}) - رمز الحالة: ${lastStatus || 'Unreachable'}`);
      }

      this.lastLatencyMs = latencyMs;
      this.lastCheckIso = new Date().toISOString();
      this.lastError = null;

      this.updateConnectivityRecord('CONNECTED', 'HEALTHY', latencyMs, null);

      return { success: true, latencyMs };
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
   * Fetches Real-time Account Balance and Equity from MT5 Bridge.
   * Discovers standard endpoints (/account, /balance, /api/account, /).
   * Updates SQLite `accounts` table (ACC-PRIMARY) and logs institutional audit.
   */
  public async fetchAccountInfo(actorId = 'SYSTEM', actorRole = 'OPERATOR'): Promise<{
    success: boolean;
    account?: Mt5AccountData;
    error?: string;
    raw?: unknown;
  }> {
    const { url } = this.getEffectiveUrl();
    if (!url) {
      const err = 'MT5_BRIDGE_URL غير معرف في الأسرار (process.env.MT5_BRIDGE_URL). يرجى ضبط المتغير في Secrets.';
      this.lastError = err;
      return { success: false, error: err };
    }

    const candidateEndpoints = [
      `${url}/account`,
      `${url}/balance`,
      `${url}/api/account`,
      `${url}/account-info`,
      `${url}/`,
    ];

    const start = Date.now();
    let accountData: Mt5AccountData | null = null;
    let rawPayload: unknown = null;
    let lastHttpErr = '';

    for (const endpoint of candidateEndpoints) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);

        const res = await fetch(endpoint, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });

        clearTimeout(timer);

        if (!res.ok) {
          lastHttpErr = `HTTP ${res.status} from ${endpoint}`;
          continue;
        }

        const json = await res.json() as Record<string, unknown>;
        rawPayload = json;

        // Support various MT5 bridge response envelopes
        const data = (json.account || json.data || json.result || json) as Record<string, unknown>;

        const balance = Number(data.balance ?? data.equity ?? data.wallet_balance);
        if (!Number.isNaN(balance) && balance >= 0) {
          const equity = Number(data.equity ?? balance);
          const margin = Number(data.margin ?? data.used_margin ?? 0);
          const freeMargin = Number(data.free_margin ?? data.available_margin ?? Math.max(0, equity - margin));
          const marginLevel = data.margin_level !== undefined ? Number(data.margin_level) : (margin > 0 ? (equity / margin) * 100 : null);
          const broker = String(data.broker || data.company || data.broker_name || data.server || 'MetaTrader 5 Bridge');
          const currency = String(data.currency || 'USD').toUpperCase();
          const login = (data.login || data.account_number || data.loginid || null) as string | number | null;
          const leverage = data.leverage !== undefined ? Number(data.leverage) : null;
          const floatingPnl = Number(data.floating_pnl ?? data.profit ?? data.floatingPnl ?? (equity - balance));
          const isDemo = Boolean(data.is_demo ?? data.demo ?? (broker.toLowerCase().includes('demo')));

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
      } catch (e) {
        lastHttpErr = e instanceof Error ? e.message : 'Network failure';
      }
    }

    const latencyMs = Date.now() - start;

    if (!accountData) {
      const errMsg = `تعذر استخراج بيانات الحساب من جسر MT5 (${this.maskUrl(url)}): ${lastHttpErr || 'الاستجابة لا تحتوي على حقل balance صالح'}`;
      this.lastError = errMsg;
      this.updateConnectivityRecord('DISCONNECTED', 'DEGRADED', latencyMs, errMsg);
      return { success: false, error: errMsg, raw: rawPayload };
    }

    // Update internal state
    this.cachedAccount = accountData;
    this.lastCheckIso = accountData.asOf;
    this.lastLatencyMs = latencyMs;
    this.lastError = null;

    // Persist into SQLite accounts table (ACC-PRIMARY)
    const now = accountData.asOf;
    const currentDrawdown = accountData.balance > 0 && accountData.equity < accountData.balance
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
      `حساب MT5 الحقيقي (${accountData.broker})`,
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

    // Update connectivity check record
    this.updateConnectivityRecord('CONNECTED', 'HEALTHY', latencyMs, null);

    // Update EMP-002 Market Source registry (SRC-MT5-RO)
    try {
      db.prepare(
        `UPDATE emp002_sources
         SET connection_status = 'CONNECTED_LIVE',
             connection_evidence = ?,
             updated_at = ?
         WHERE source_id = 'SRC-MT5-RO'`
      ).run(
        `تم التحقق من اتصال جسر MT5 الفعلي: الرصيد ${accountData.balance} ${accountData.currency} | السيولة ${accountData.equity} | الوسيط ${accountData.broker}`,
        now
      );
    } catch {
      // Table may not exist in some lightweight testing contexts
    }

    appendAuditLog(actorId, actorRole, 'MT5_SYNC_BALANCE', 'accounts', 'ACC-PRIMARY', {
      balance: accountData.balance,
      equity: accountData.equity,
      currency: accountData.currency,
      broker: accountData.broker,
      latencyMs,
    });

    return { success: true, account: accountData, raw: rawPayload };
  }

  /**
   * Fetches Real-time Gold Price Quote (Bid, Ask, Spread) from MT5 Bridge.
   * Discovers quote endpoints (/quote, /price, /rates, /symbol).
   * Updates latest market price cache and inserts candle tick.
   */
  public async fetchGoldQuote(symbol = 'XAUUSD', actorId = 'SYSTEM', actorRole = 'OPERATOR'): Promise<{
    success: boolean;
    quote?: Mt5QuoteData;
    error?: string;
  }> {
    const { url } = this.getEffectiveUrl();
    if (!url) {
      const err = 'MT5_BRIDGE_URL غير معرف في الأسرار (process.env.MT5_BRIDGE_URL).';
      this.lastError = err;
      return { success: false, error: err };
    }

    const candidateEndpoints = [
      `${url}/quote?symbol=${encodeURIComponent(symbol)}`,
      `${url}/price?symbol=${encodeURIComponent(symbol)}`,
      `${url}/rates?symbol=${encodeURIComponent(symbol)}`,
      `${url}/api/quote?symbol=${encodeURIComponent(symbol)}`,
      `${url}/quotes`,
      `${url}/prices`,
      `${url}/quote`,
      `${url}/price`,
    ];

    const start = Date.now();
    let quoteData: Mt5QuoteData | null = null;
    let lastErr = '';

    for (const endpoint of candidateEndpoints) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);

        const res = await fetch(endpoint, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });

        clearTimeout(timer);

        if (!res.ok) {
          lastErr = `HTTP ${res.status} from ${endpoint}`;
          continue;
        }

        const json = await res.json() as Record<string, unknown>;
        const rawQuote = (json.quote || json[symbol] || json.XAUUSD || json.data || json) as Record<string, unknown>;

        const bid = Number(rawQuote.bid ?? rawQuote.price ?? rawQuote.last);
        const ask = Number(rawQuote.ask ?? (bid > 0 ? bid + (Number(rawQuote.spread || 0.35)) : 0));

        if (!Number.isNaN(bid) && bid > 0) {
          const spread = rawQuote.spread !== undefined ? Number(rawQuote.spread) : Number((ask - bid).toFixed(2));
          const last = Number(rawQuote.last ?? ((bid + ask) / 2).toFixed(2));
          const timestamp = String(rawQuote.time || rawQuote.timestamp || new Date().toISOString());

          quoteData = {
            symbol,
            bid: Number(bid.toFixed(2)),
            ask: Number(ask.toFixed(2)),
            spread: Number(spread.toFixed(2)),
            last,
            timestamp,
            latencyMs: Date.now() - start,
          };
          break;
        }
      } catch (e) {
        lastErr = e instanceof Error ? e.message : 'Network quote error';
      }
    }

    const latencyMs = Date.now() - start;

    if (!quoteData) {
      const errMsg = `تعذر جلب سعر ${symbol} من جسر MT5: ${lastErr || 'لم يتم العثور على حقول bid/ask صالحة'}`;
      this.lastError = errMsg;
      return { success: false, error: errMsg };
    }

    this.cachedQuote = quoteData;
    this.lastCheckIso = new Date().toISOString();
    this.lastLatencyMs = latencyMs;
    this.lastError = null;

    // Upsert latest bar/tick into SQLite market_data so all engines immediately see real updated market data
    try {
      const parsedTs = Date.parse(quoteData.timestamp);
      const epochMs = Number.isFinite(parsedTs) ? parsedTs : Date.now();
      const bucketMs = Math.floor(epochMs / (15 * 60 * 1000)) * (15 * 60 * 1000);
      db.prepare(
        `INSERT INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
         VALUES ('XAUUSD', 'M15', ?, ?, ?, ?, ?, 1, ?, 'MT5_BRIDGE_LIVE', 0)
         ON CONFLICT(symbol, timeframe, ts, data_source) DO UPDATE SET
           high = MAX(high, excluded.high),
           low = MIN(low, excluded.low),
           close = excluded.close,
           volume = volume + 1,
           spread = excluded.spread`
      ).run(
        bucketMs,
        quoteData.last,
        Math.max(quoteData.bid, quoteData.ask, quoteData.last),
        Math.min(quoteData.bid, quoteData.ask, quoteData.last),
        quoteData.last,
        quoteData.spread
      );
    } catch {
      // Best-effort database upsert
    }

    this.updateConnectivityRecord('CONNECTED', 'HEALTHY', latencyMs, null);

    appendAuditLog(actorId, actorRole, 'MT5_SYNC_PRICE', 'market_data', symbol, {
      bid: quoteData.bid,
      ask: quoteData.ask,
      spread: quoteData.spread,
      latencyMs,
    });

    return { success: true, quote: quoteData };
  }

  /**
   * Concurrently synchronizes both Account Balance and Live Prices from MT5 Bridge.
   */
  public async syncAll(actorId = 'SYSTEM', actorRole = 'OPERATOR'): Promise<{
    success: boolean;
    account?: Mt5AccountData;
    quote?: Mt5QuoteData;
    errors: string[];
    asOf: string;
  }> {
    const errors: string[] = [];
    const [acctRes, quoteRes] = await Promise.allSettled([
      this.fetchAccountInfo(actorId, actorRole),
      this.fetchGoldQuote('XAUUSD', actorId, actorRole),
    ]);

    let account: Mt5AccountData | undefined;
    let quote: Mt5QuoteData | undefined;

    if (acctRes.status === 'fulfilled') {
      if (acctRes.value.success && acctRes.value.account) {
        account = acctRes.value.account;
      } else if (acctRes.value.error) {
        errors.push(acctRes.value.error);
      }
    } else {
      errors.push(`Account sync exception: ${acctRes.reason}`);
    }

    if (quoteRes.status === 'fulfilled') {
      if (quoteRes.value.success && quoteRes.value.quote) {
        quote = quoteRes.value.quote;
      } else if (quoteRes.value.error) {
        errors.push(quoteRes.value.error);
      }
    } else {
      errors.push(`Quote sync exception: ${quoteRes.reason}`);
    }

    return {
      success: Boolean(account || quote),
      account,
      quote,
      errors,
      asOf: new Date().toISOString(),
    };
  }

  private updateConnectivityRecord(status: string, health: string, latencyMs: number, err: string | null): void {
    try {
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO connectivity_checks (service_key, service_name, connection_status, last_successful_check, last_error, latency_ms, data_freshness, health_status, updated_at)
         VALUES ('mt5_bridge', 'MetaTrader 5 Bridge (Balance & Price)', ?, ?, ?, ?, 'LIVE_BRIDGE', ?, ?)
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
