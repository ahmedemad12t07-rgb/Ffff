import crypto from 'node:crypto';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { db } from '../db.ts';
import { isOfflineBuildMode, setOfflineBuildMode } from '../offlineMode.ts';
import {
  canAttemptServiceCall,
  recordServiceFailure,
  recordServiceSuccess,
  redactUrlAndSecrets,
} from '../utils/connectionResilience.ts';

export const GEMINI_PRIMARY_FLASH_MODEL = 'gemini-4-hydrogen';
export const GEMINI_FALLBACK_FLASH_MODEL = 'gemini-3.5-flash-lite';

const GEMINI_HTTP_TIMEOUT_MS = 25_000;
const MAX_CACHED_CLIENTS = 2;
const MAX_RESPONSE_CACHE_ENTRIES = 32;

const geminiClientPool = new Map<string, GoogleGenAI>();
const geminiResponseCache = new Map<string, { expiresAt: number; result: InstitutionalGeminiGenerationResult }>();
let geminiClientCreations = 0;
let geminiClientReuses = 0;
let geminiResponseCacheHits = 0;
let geminiResponseCacheMisses = 0;

function getOrCreateGeminiClient(apiKey: string): GoogleGenAI {
  const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
  const existing = geminiClientPool.get(keyHash);
  if (existing) {
    geminiClientReuses++;
    // Refresh LRU order
    geminiClientPool.delete(keyHash);
    geminiClientPool.set(keyHash, existing);
    return existing;
  }
  while (geminiClientPool.size >= MAX_CACHED_CLIENTS) {
    const oldest = geminiClientPool.keys().next().value;
    if (oldest === undefined) break;
    geminiClientPool.delete(oldest);
  }
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: GEMINI_HTTP_TIMEOUT_MS,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  geminiClientPool.set(keyHash, client);
  geminiClientCreations++;
  return client;
}

export function getGeminiClientTelemetry() {
  return {
    cachedClientCount: geminiClientPool.size,
    maxCachedClients: MAX_CACHED_CLIENTS,
    clientCreations: geminiClientCreations,
    clientReuses: geminiClientReuses,
    responseCacheSize: geminiResponseCache.size,
    maxResponseCacheEntries: MAX_RESPONSE_CACHE_ENTRIES,
    responseCacheHits: geminiResponseCacheHits,
    responseCacheMisses: geminiResponseCacheMisses,
    defaultResponseCacheEnabled: false,
  };
}

export function clearGeminiClientCache(): void {
  geminiClientPool.clear();
  geminiResponseCache.clear();
}

export type GeminiProviderState =
  | 'KEY_MISSING'
  | 'OFFLINE_BLOCKED'
  | 'CIRCUIT_OPEN'
  | 'REQUEST_SUCCESS'
  | 'QUOTA_EXCEEDED'
  | 'AUTH_ERROR'
  | 'MODEL_UNAVAILABLE'
  | 'TIMEOUT'
  | 'TRANSIENT_ERROR';

export function classifyGeminiErrorState(err: unknown): GeminiProviderState {
  const msg = (err instanceof Error ? err.message : String(err)).toUpperCase();
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('QUOTA')) {
    return 'QUOTA_EXCEEDED';
  }
  if (msg.includes('401') || msg.includes('403') || msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
    return 'AUTH_ERROR';
  }
  if (msg.includes('404') || msg.includes('NOT_FOUND') || msg.includes('MODEL_NOT_FOUND')) {
    return 'MODEL_UNAVAILABLE';
  }
  if (msg.includes('TIMEOUT') || msg.includes('ETIMEDOUT') || msg.includes('ABORT')) {
    return 'TIMEOUT';
  }
  return 'TRANSIENT_ERROR';
}

function formatAgentServicesFreshnessWithUnits(baseTag: string): string {
  try {
    const row = db
      .prepare(`SELECT data_freshness FROM connectivity_checks WHERE service_key = 'agent_services'`)
      .get() as { data_freshness?: string | null } | undefined;
    const prev = String(row?.data_freshness || '');
    const unitsIdx = prev.indexOf('|UNITS=');
    if (unitsIdx !== -1) {
      return `${baseTag}${prev.slice(unitsIdx)}`;
    }
  } catch {
    // non-fatal
  }
  return baseTag;
}

export function getConfiguredGeminiApiKey(allowGoogleApiKeyFallback = false): string | null {
  const candidates = allowGoogleApiKeyFallback
    ? [process.env.GEMINI_API_KEY, process.env.GOOGLE_API_KEY]
    : [process.env.GEMINI_API_KEY];
  for (const candidate of candidates) {
    const raw = candidate?.trim().replace(/^["']|["']$/g, '').trim();
    if (raw && raw !== 'MY_GEMINI_API_KEY' && raw !== 'YOUR_GEMINI_API_KEY' && raw.length >= 10) {
      return raw;
    }
  }
  return null;
}

function clearSystemOfflineIfNeeded(): void {
  try {
    if (!isOfflineBuildMode()) return;
    const row = db
      .prepare(`SELECT updated_by FROM institution_settings WHERE key = 'OFFLINE_BUILD_MODE'`)
      .get() as { updated_by?: string } | undefined;
    if (!row || !row.updated_by || row.updated_by === 'SYSTEM') {
      setOfflineBuildMode(false, 'GEMINI_AUTO_ONLINE');
    }
  } catch {
    // Non-fatal
  }
}

function isRetriableOrFallbackGeminiError(err: unknown): { retryTransient: boolean; fallbackModel: boolean } {
  const msg = (err instanceof Error ? err.message : String(err)).toUpperCase();
  const isTransient =
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('HIGH DEMAND') ||
    msg.includes('OVERLOADED') ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('ECONNRESET') ||
    msg.includes('FETCH FAILED');
  const isModelNotFound = msg.includes('404') || msg.includes('NOT_FOUND') || msg.includes('MODEL_NOT_FOUND');
  return {
    retryTransient: isTransient,
    fallbackModel: isTransient || isModelNotFound,
  };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateWithFlashFallback(
  ai: GoogleGenAI,
  params: {
    contents: string;
    systemInstruction?: string;
    lowLatency?: boolean;
    responseMimeType?: string;
    useThinkingConfig?: boolean;
  }
): Promise<{ text: string; model: string; fallbackUsed: boolean }> {
  const tryModels = [GEMINI_PRIMARY_FLASH_MODEL, GEMINI_FALLBACK_FLASH_MODEL] as const;
  const retryDelayMs = process.env.VITEST || process.env.NODE_ENV === 'test' ? 5 : 350;
  let lastError: unknown = null;

  for (const model of tryModels) {
    const maxAttempts = model === GEMINI_PRIMARY_FLASH_MODEL ? 2 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const config: Record<string, unknown> = {};
        if (params.systemInstruction) {
          config.systemInstruction = params.systemInstruction;
        }
        if (params.responseMimeType) {
          config.responseMimeType = params.responseMimeType;
        }
        if (params.useThinkingConfig !== false) {
          if (model === GEMINI_PRIMARY_FLASH_MODEL) {
            config.thinkingConfig = {
              thinkingLevel: params.lowLatency ? ThinkingLevel.LOW : ThinkingLevel.MEDIUM,
            };
          } else {
            config.thinkingConfig = {
              thinkingLevel: ThinkingLevel.MINIMAL,
            };
          }
        }

        const hasConfig = Object.keys(config).length > 0;
        const response = await ai.models.generateContent({
          model,
          contents: params.contents,
          ...(hasConfig ? { config } : {}),
        });

        return {
          text: response.text?.trim() || '',
          model,
          fallbackUsed: model !== GEMINI_PRIMARY_FLASH_MODEL,
        };
      } catch (err) {
        lastError = err;
        const cls = isRetriableOrFallbackGeminiError(err);
        if (attempt < maxAttempts && cls.retryTransient) {
          await sleepMs(retryDelayMs);
          continue;
        }
        if (!cls.fallbackModel) {
          throw err;
        }
        break;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError || 'Gemini API request failed'));
}

export interface InstitutionalGeminiGenerationResult {
  ok: boolean;
  configured: boolean;
  offlineBlocked: boolean;
  aiState: GeminiProviderState;
  model: string | null;
  primaryModel: string;
  fallbackUsed: boolean;
  text: string | null;
  error?: string;
  latencyMs: number;
}

export async function generateInstitutionalGeminiContent(params: {
  contents: string;
  systemInstruction?: string;
  lowLatency?: boolean;
  responseMimeType?: string;
  respectOfflineMode?: boolean;
  useThinkingConfig?: boolean;
  allowGoogleApiKeyFallback?: boolean;
  /**
   * Opt-in short-TTL response cache (ms). Defaults to 0 (DISABLED) so fresh evidence,
   * governance decisions, approvals, and authorizations are NEVER served from cache.
   */
  cacheTtlMs?: number;
}): Promise<InstitutionalGeminiGenerationResult> {
  const start = Date.now();
  const respectOffline = params.respectOfflineMode !== false;

  if (respectOffline && isOfflineBuildMode()) {
    return {
      ok: false,
      configured: false,
      offlineBlocked: true,
      aiState: 'OFFLINE_BLOCKED',
      model: null,
      primaryModel: GEMINI_PRIMARY_FLASH_MODEL,
      fallbackUsed: false,
      text: null,
      error: 'OFFLINE_BUILD_MODE = true: Outbound Gemini API calls disabled.',
      latencyMs: Date.now() - start,
    };
  }

  const apiKey = getConfiguredGeminiApiKey(Boolean(params.allowGoogleApiKeyFallback));
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      offlineBlocked: false,
      aiState: 'KEY_MISSING',
      model: null,
      primaryModel: GEMINI_PRIMARY_FLASH_MODEL,
      fallbackUsed: false,
      text: null,
      error: 'GEMINI_API_KEY is not configured on server.',
      latencyMs: Date.now() - start,
    };
  }

  const breaker = canAttemptServiceCall('GEMINI_API', { failureThreshold: 4, cooldownMs: 25_000 });
  if (!breaker.allowed) {
    return {
      ok: false,
      configured: true,
      offlineBlocked: false,
      aiState: 'CIRCUIT_OPEN',
      model: null,
      primaryModel: GEMINI_PRIMARY_FLASH_MODEL,
      fallbackUsed: false,
      text: null,
      error: `CIRCUIT_OPEN for GEMINI_API (retry after ${Math.ceil(breaker.retryAfterMs / 1000)}s)`,
      latencyMs: Date.now() - start,
    };
  }

  const cacheTtlMs =
    typeof params.cacheTtlMs === 'number' && Number.isFinite(params.cacheTtlMs) && params.cacheTtlMs > 0
      ? Math.min(300_000, Math.floor(params.cacheTtlMs))
      : 0;
  const responseCacheKey =
    cacheTtlMs > 0
      ? crypto
          .createHash('sha256')
          .update(
            JSON.stringify([
              GEMINI_PRIMARY_FLASH_MODEL,
              params.systemInstruction ?? '',
              params.contents,
              params.responseMimeType ?? '',
              Boolean(params.lowLatency),
              params.useThinkingConfig !== false,
            ])
          )
          .digest('hex')
      : null;

  if (responseCacheKey) {
    const cached = geminiResponseCache.get(responseCacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      geminiResponseCacheHits++;
      geminiResponseCache.delete(responseCacheKey);
      geminiResponseCache.set(responseCacheKey, cached);
      return { ...cached.result, latencyMs: Date.now() - start };
    }
    if (cached) {
      geminiResponseCache.delete(responseCacheKey);
    }
    geminiResponseCacheMisses++;
  }

  try {
    const ai = getOrCreateGeminiClient(apiKey);
    const result = await generateWithFlashFallback(ai, {
      contents: params.contents,
      systemInstruction: params.systemInstruction,
      lowLatency: params.lowLatency,
      responseMimeType: params.responseMimeType,
      useThinkingConfig: params.useThinkingConfig,
    });
    const latencyMs = Date.now() - start;
    recordServiceSuccess('GEMINI_API', latencyMs, { failureThreshold: 4, cooldownMs: 25_000 });
    clearSystemOfflineIfNeeded();
    const out: InstitutionalGeminiGenerationResult = {
      ok: true,
      configured: true,
      offlineBlocked: false,
      aiState: 'REQUEST_SUCCESS',
      model: result.model,
      primaryModel: GEMINI_PRIMARY_FLASH_MODEL,
      fallbackUsed: result.fallbackUsed,
      text: result.text,
      latencyMs,
    };
    if (responseCacheKey && cacheTtlMs > 0) {
      while (geminiResponseCache.size >= MAX_RESPONSE_CACHE_ENTRIES) {
        const oldest = geminiResponseCache.keys().next().value;
        if (oldest === undefined) break;
        geminiResponseCache.delete(oldest);
      }
      geminiResponseCache.set(responseCacheKey, { expiresAt: Date.now() + cacheTtlMs, result: out });
    }
    return out;
  } catch (err) {
    const latencyMs = Date.now() - start;
    const safeErr = redactUrlAndSecrets(err instanceof Error ? err.message : String(err), apiKey);
    const aiState = classifyGeminiErrorState(err);
    recordServiceFailure('GEMINI_API', safeErr, latencyMs, { failureThreshold: 4, cooldownMs: 25_000 }, apiKey);
    return {
      ok: false,
      configured: true,
      offlineBlocked: false,
      aiState,
      model: null,
      primaryModel: GEMINI_PRIMARY_FLASH_MODEL,
      fallbackUsed: false,
      text: null,
      error: safeErr,
      latencyMs,
    };
  }
}

export async function runInstitutionalAgentBriefing(params: {
  agentId: string;
  prompt: string;
  contextSnapshot: Record<string, unknown>;
}): Promise<{
  ok: boolean;
  configured: boolean;
  model?: string;
  fallbackUsed?: boolean;
  text?: string;
  error?: string;
  latencyMs: number;
}> {
  const now = new Date().toISOString();
  const systemInstruction = `أنت الوحدة المؤسسية (${params.agentId}) ضمن نظام SUPREME CEO V3.0 في مؤسسة SUPREME GOLD AI INSTITUTION المتخصصة في XAUUSD.
قواعد صارمة:
1. أجب باللغة العربية المؤسسية الرصينة مع استخدام المصطلحات التقنية الإنجليزية عند الحاجة.
2. اعتمد فقط على الحقائق والأرقام الواردة في لقطة البيانات الحقيقية المرفقة. إذا كانت بيانات السوق غير متصلة أو كانت البيانات تحمل وسم DEMO، اذكر ذلك بوضوح تام.
3. يُمنع اختراع أسعار ذهب حية أو نتائج صفقات غير موجودة في البيانات المرفقة.
4. قدم الإجابة في بنود تنفيذية واضحة: (الخلاصة، الأدلة، مستوى عدم اليقين، التوصية المقيدة بالحوكمة).`;

  const result = await generateInstitutionalGeminiContent({
    contents: `طلب التحليل والتنفيذ:\n${params.prompt}\n\nلقطة حالة المؤسسة الحالية:\n${JSON.stringify(params.contextSnapshot, null, 2)}`,
    systemInstruction,
    lowLatency: false,
    respectOfflineMode: false,
  });

  if (!result.configured) {
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'NOT_CONFIGURED', last_error = 'GEMINI_API_KEY غير مهيأ في الخادم', latency_ms = ?, health_status = 'UNCONFIGURED', updated_at = ?
       WHERE service_key = 'agent_services'`
    ).run(result.latencyMs, now);

    return {
      ok: false,
      configured: false,
      error: 'مفتاح محرك الذكاء الاصطناعي GEMINI_API_KEY غير مهيأ في إعدادات الخادم (Secrets / Environment Variables).',
      latencyMs: result.latencyMs,
    };
  }

  if (result.ok) {
    const text = result.text || 'لم يُرجع المحرك مخرجات نصية.';

    const nextFreshness = formatAgentServicesFreshnessWithUnits('REALTIME_AI');
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'CONNECTED', last_successful_check = ?, last_error = NULL, latency_ms = ?, data_freshness = ?, health_status = 'HEALTHY', updated_at = ?
       WHERE service_key = 'agent_services'`
    ).run(now, result.latencyMs, nextFreshness, now);

    // Do NOT auto-activate gated IDLE minds (EMP-012 / EMP-015) purely from a text briefing.
    const isGatedMind = params.agentId === 'EMP-012' || params.agentId === 'EMP-015';
    if (isGatedMind) {
      db.prepare(
        `UPDATE agents SET last_report = ?, task_count = task_count + 1, last_updated = ? WHERE id = ?`
      ).run(text.slice(0, 180), now, params.agentId);
    } else {
      db.prepare(
        `UPDATE agents SET status = 'ACTIVE', last_report = ?, task_count = task_count + 1, last_updated = ? WHERE id = ?`
      ).run(text.slice(0, 180), now, params.agentId);
    }

    return {
      ok: true,
      configured: true,
      model: result.model ?? GEMINI_PRIMARY_FLASH_MODEL,
      fallbackUsed: result.fallbackUsed,
      text,
      latencyMs: result.latencyMs,
    };
  }

  const message = result.error || 'فشل الاتصال بمحرك Gemini AI';
  db.prepare(
    `UPDATE connectivity_checks
     SET connection_status = 'DISCONNECTED', last_error = ?, latency_ms = ?, health_status = 'ERROR', updated_at = ?
     WHERE service_key = 'agent_services'`
  ).run(message, result.latencyMs, now);

  return {
    ok: false,
    configured: true,
    error: message,
    latencyMs: result.latencyMs,
  };
}

export async function probeGeminiConnectivity(): Promise<{
  connected: boolean;
  configured: boolean;
  aiState: GeminiProviderState;
  model?: string;
  fallbackUsed?: boolean;
  latencyMs: number;
  error?: string;
}> {
  const now = new Date().toISOString();
  const result = await generateInstitutionalGeminiContent({
    contents: 'Respond with OK only.',
    lowLatency: true,
    respectOfflineMode: false,
  });

  if (!result.configured) {
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'NOT_CONFIGURED', last_error = 'GEMINI_API_KEY غير مهيأ', latency_ms = ?, health_status = 'UNCONFIGURED', updated_at = ?
       WHERE service_key = 'agent_services'`
    ).run(result.latencyMs, now);
    return {
      connected: false,
      configured: false,
      aiState: result.aiState,
      latencyMs: result.latencyMs,
      error: 'GEMINI_API_KEY غير مهيأ',
    };
  }

  if (result.ok) {
    const nextFreshness = formatAgentServicesFreshnessWithUnits('REALTIME_AI');
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'CONNECTED', last_successful_check = ?, last_error = NULL, latency_ms = ?, data_freshness = ?, health_status = 'HEALTHY', updated_at = ?
       WHERE service_key = 'agent_services'`
    ).run(now, result.latencyMs, nextFreshness, now);
    return {
      connected: true,
      configured: true,
      aiState: result.aiState,
      model: result.model ?? GEMINI_PRIMARY_FLASH_MODEL,
      fallbackUsed: result.fallbackUsed,
      latencyMs: result.latencyMs,
    };
  }

  const message = result.error || 'فشل الفحص';
  db.prepare(
    `UPDATE connectivity_checks
     SET connection_status = 'DISCONNECTED', last_error = ?, latency_ms = ?, health_status = 'ERROR', updated_at = ?
     WHERE service_key = 'agent_services'`
  ).run(message, result.latencyMs, now);
  return {
    connected: false,
    configured: true,
    aiState: result.aiState,
    latencyMs: result.latencyMs,
    error: message,
  };
}
