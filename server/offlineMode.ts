import { appendAuditLog, db } from './db.ts';

export interface PreservedIntegrationItem {
  key: string;
  label: string;
  target: string;
  configured: boolean;
  source: 'DB_SETTINGS' | 'ENV' | 'NONE';
  preview: string | null;
}

function readBooleanSetting(key: string): boolean | null {
  try {
    const row = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = ?`)
      .get(key) as { value_json: string } | undefined;
    if (!row) return null;
    const parsed = JSON.parse(row.value_json);
    if (typeof parsed === 'boolean') return parsed;
    if (typeof parsed === 'string') {
      const norm = parsed.trim().toLowerCase();
      if (norm === 'true') return true;
      if (norm === 'false') return false;
    }
    return null;
  } catch {
    return null;
  }
}

function readStringSetting(key: string): string | null {
  try {
    const row = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = ?`)
      .get(key) as { value_json: string } | undefined;
    if (!row) return null;
    const parsed = JSON.parse(row.value_json);
    return typeof parsed === 'string' && parsed.trim().length > 0 ? parsed.trim() : null;
  } catch {
    return null;
  }
}

function maskSecret(val: string): string {
  if (val.length <= 8) return '****';
  return `${val.slice(0, 4)}...${val.slice(-4)}`;
}

function sanitizeUrlForDisplay(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '—';
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      parsed.username = parsed.username ? '****' : '';
      parsed.password = parsed.password ? '****' : '';
    }
    const sensitiveParam = /(api[-_]?key|token|secret|password|auth|sig|signature|key)/i;
    for (const [k] of parsed.searchParams.entries()) {
      if (sensitiveParam.test(k)) {
        parsed.searchParams.set(k, '****');
      }
    }
    return parsed.toString();
  } catch {
    return trimmed.replace(/([?&](?:api[-_]?key|token|secret|password|auth|key)=)[^&\s]+/gi, '$1****');
  }
}

/**
 * Checks whether OFFLINE_BUILD_MODE is active.
 * Priority: institution_settings['OFFLINE_BUILD_MODE'] -> process.env.OFFLINE_BUILD_MODE -> false (live free feeds active by default).
 */
export function isOfflineBuildMode(): boolean {
  const dbPrimary = readBooleanSetting('OFFLINE_BUILD_MODE');
  if (dbPrimary !== null) return dbPrimary;

  const dbLegacy = readBooleanSetting('offline_build_mode');
  if (dbLegacy !== null) return dbLegacy;

  const envVal = process.env.OFFLINE_BUILD_MODE?.trim().toLowerCase();
  if (envVal === 'true') return true;
  if (envVal === 'false') return false;

  return false;
}

export function setOfflineBuildMode(enabled: boolean, actorId = 'SYSTEM'): { offlineBuildMode: boolean; updatedAt: string } {
  const now = new Date().toISOString();
  const upsert = db.prepare(
    `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
  );
  upsert.run('OFFLINE_BUILD_MODE', JSON.stringify(Boolean(enabled)), actorId, now);

  if (enabled) {
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'OFFLINE_MODE',
           last_error = NULL,
           data_freshness = 'LOCAL_INTERNAL_ONLY',
           health_status = 'STANDBY_OFFLINE',
           updated_at = ?
       WHERE service_key IN ('historical_data_api', 'market_data_api', 'deriv_api', 'broker_api')`
    ).run(now);
  } else {
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'PENDING_PROBE',
           last_error = NULL,
           data_freshness = 'READY_TO_SYNC',
           health_status = 'STANDBY',
           updated_at = ?
       WHERE service_key IN ('historical_data_api', 'market_data_api', 'deriv_api', 'broker_api')
         AND connection_status = 'OFFLINE_MODE'`
    ).run(now);
  }

  return { offlineBuildMode: Boolean(enabled), updatedAt: now };
}

export function getPreservedIntegrationsStatus(): PreservedIntegrationItem[] {
  const tdEnvKey = process.env.TWELVE_DATA_API_KEY?.trim() || '';
  const instEnvKey = process.env.INSTITUTIONAL_API_KEY?.trim() || '';
  const tdKey = tdEnvKey || instEnvKey;
  const tdKeyName = tdEnvKey ? 'TWELVE_DATA_API_KEY' : 'INSTITUTIONAL_API_KEY';
  const derivTokenEnv = process.env.DERIV_API_TOKEN?.trim() || '';
  const derivTokenDb = readStringSetting('deriv_api_token') || '';
  const derivToken = derivTokenEnv || derivTokenDb;

  const derivWsEnv = process.env.DERIV_WS_URL?.trim() || '';
  const derivWsDb = readStringSetting('deriv_ws_url') || '';
  const derivWs = derivWsDb || derivWsEnv || 'wss://api.derivws.com/trading/v1/options/ws/public';

  const emp003Py = process.env.EMP003_PYTHON_WORKER_URL?.trim() || '';
  const emp005Py = process.env.EMP005_PYTHON_WORKER_URL?.trim() || '';
  const emp005Token = process.env.EMP005_PYTHON_WORKER_TOKEN?.trim() || '';
  const marketUrl = process.env.MARKET_DATA_API_URL?.trim() || '';
  const brokerUrl = process.env.BROKER_API_URL?.trim() || '';
  const mt5BridgeEnv = process.env.MT5_BRIDGE_URL?.trim() || '';
  const mt5BridgeDb = readStringSetting('MT5_BRIDGE_URL') || readStringSetting('mt5_bridge_url') || '';
  const mt5Bridge = mt5BridgeEnv || mt5BridgeDb;

  const safeMt5 = mt5Bridge ? sanitizeUrlForDisplay(mt5Bridge) : '—';
  const safeEmp003Py = emp003Py ? sanitizeUrlForDisplay(emp003Py) : '—';
  const safeEmp005Py = emp005Py ? sanitizeUrlForDisplay(emp005Py) : '—';
  const safeMarketUrl = marketUrl ? sanitizeUrlForDisplay(marketUrl) : '—';
  const safeBrokerUrl = brokerUrl ? sanitizeUrlForDisplay(brokerUrl) : '—';

  return [
    {
      key: 'MT5_BRIDGE_URL',
      label: 'MetaTrader 5 Bridge REST API (Balance Only)',
      target: safeMt5,
      configured: mt5Bridge.length > 0,
      source: mt5BridgeDb ? 'DB_SETTINGS' : mt5BridgeEnv ? 'ENV' : 'NONE',
      preview: mt5Bridge.length > 0 ? (safeMt5.length > 26 ? `${safeMt5.slice(0, 18)}...${safeMt5.slice(-6)}` : safeMt5) : null,
    },
    {
      key: tdKeyName,
      label: 'Twelve Data API (Disabled / Optional Legacy Key)',
      target: 'https://api.twelvedata.com/quote',
      configured: tdKey.length > 0,
      source: tdKey.length > 0 ? 'ENV' : 'NONE',
      preview: tdKey.length > 0 ? maskSecret(tdKey) : null,
    },
    {
      key: 'DERIV_API_TOKEN',
      label: 'Deriv WebSocket Demo Broker & Quotes',
      target: sanitizeUrlForDisplay(derivWs),
      configured: derivToken.length > 0,
      source: derivTokenDb ? 'DB_SETTINGS' : derivTokenEnv ? 'ENV' : 'NONE',
      preview: derivToken.length > 0 ? maskSecret(derivToken) : null,
    },
    {
      key: 'EMP003_PYTHON_WORKER_URL',
      label: 'EMP-003 External Python Worker',
      target: safeEmp003Py,
      configured: emp003Py.length > 0,
      source: emp003Py ? 'ENV' : 'NONE',
      preview: emp003Py ? safeEmp003Py : null,
    },
    {
      key: 'EMP005_PYTHON_WORKER_URL',
      label: 'EMP-005 Python FastAPI Quant Engine',
      target: safeEmp005Py,
      configured: emp005Py.length > 0 || emp005Token.length > 0,
      source: emp005Py || emp005Token ? 'ENV' : 'NONE',
      preview: emp005Py ? safeEmp005Py : (emp005Token ? `Token ${maskSecret(emp005Token)}` : null),
    },
    {
      key: 'MARKET_DATA_API_URL',
      label: 'Optional Market Feed Endpoint',
      target: safeMarketUrl,
      configured: marketUrl.length > 0,
      source: marketUrl ? 'ENV' : 'NONE',
      preview: marketUrl ? safeMarketUrl : null,
    },
    {
      key: 'BROKER_API_URL',
      label: 'Optional Broker Gateway Endpoint',
      target: safeBrokerUrl,
      configured: brokerUrl.length > 0,
      source: brokerUrl ? 'ENV' : 'NONE',
      preview: brokerUrl ? safeBrokerUrl : null,
    },
  ];
}

export function logOfflineBypass(actorId: string, actorRole: string, targetService: string): void {
  appendAuditLog(actorId, actorRole, 'OFFLINE_BUILD_MODE_BYPASS', 'institution_settings', 'OFFLINE_BUILD_MODE', {
    targetService,
    offlineBuildMode: true,
  });
}
