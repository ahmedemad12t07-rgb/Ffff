import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { db } from '../db.ts';
import { isOfflineBuildMode, setOfflineBuildMode } from '../offlineMode.ts';

export const GEMINI_PRIMARY_FLASH_MODEL = 'gemini-4-hydrogen';
export const GEMINI_FALLBACK_FLASH_MODEL = 'gemini-3.5-flash-lite';

export function getConfiguredGeminiApiKey(): string | null {
  const raw = process.env.GEMINI_API_KEY?.trim().replace(/^["']|["']$/g, '').trim();
  if (!raw || raw === 'MY_GEMINI_API_KEY' || raw === 'YOUR_GEMINI_API_KEY' || raw.length < 10) {
    return null;
  }
  return raw;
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

async function generateWithFlashFallback(
  ai: GoogleGenAI,
  params: {
    contents: string;
    systemInstruction?: string;
    lowLatency?: boolean;
  }
): Promise<{ text: string; model: string }> {
  const tryModels = [GEMINI_PRIMARY_FLASH_MODEL, GEMINI_FALLBACK_FLASH_MODEL] as const;
  let lastError: unknown = null;

  for (const model of tryModels) {
    try {
      const config: Record<string, unknown> = {};
      if (params.systemInstruction) {
        config.systemInstruction = params.systemInstruction;
      }
      if (model === GEMINI_PRIMARY_FLASH_MODEL) {
        config.thinkingConfig = {
          thinkingLevel: params.lowLatency ? ThinkingLevel.LOW : ThinkingLevel.MEDIUM,
        };
      } else {
        config.thinkingConfig = {
          thinkingLevel: ThinkingLevel.MINIMAL,
        };
      }

      const response = await ai.models.generateContent({
        model,
        contents: params.contents,
        config,
      });

      return {
        text: response.text?.trim() || '',
        model,
      };
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isQuotaOrModelErr =
        msg.includes('429') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('503') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('high demand') ||
        msg.includes('overloaded') ||
        msg.includes('404') ||
        msg.includes('NOT_FOUND');
      if (!isQuotaOrModelErr) {
        throw err;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError || 'Gemini API request failed'));
}

export async function runInstitutionalAgentBriefing(params: {
  agentId: string;
  prompt: string;
  contextSnapshot: Record<string, unknown>;
}): Promise<{
  ok: boolean;
  configured: boolean;
  model?: string;
  text?: string;
  error?: string;
  latencyMs: number;
}> {
  const start = Date.now();
  const apiKey = getConfiguredGeminiApiKey();
  const now = new Date().toISOString();

  if (!apiKey) {
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'NOT_CONFIGURED', last_error = 'GEMINI_API_KEY غير مهيأ في الخادم', latency_ms = ?, health_status = 'UNCONFIGURED', updated_at = ?
       WHERE service_key = 'agent_services'`
    ).run(Date.now() - start, now);

    return {
      ok: false,
      configured: false,
      error: 'مفتاح محرك الذكاء الاصطناعي GEMINI_API_KEY غير مهيأ في إعدادات الخادم (Secrets / Environment Variables).',
      latencyMs: Date.now() - start,
    };
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const systemInstruction = `أنت الوحدة المؤسسية (${params.agentId}) ضمن نظام SUPREME CEO V3.0 في مؤسسة SUPREME GOLD AI INSTITUTION المتخصصة في XAUUSD.
قواعد صارمة:
1. أجب باللغة العربية المؤسسية الرصينة مع استخدام المصطلحات التقنية الإنجليزية عند الحاجة.
2. اعتمد فقط على الحقائق والأرقام الواردة في لقطة البيانات الحقيقية المرفقة. إذا كانت بيانات السوق غير متصلة أو كانت البيانات تحمل وسم DEMO، اذكر ذلك بوضوح تام.
3. يُمنع اختراع أسعار ذهب حية أو نتائج صفقات غير موجودة في البيانات المرفقة.
4. قدم الإجابة في بنود تنفيذية واضحة: (الخلاصة، الأدلة، مستوى عدم اليقين، التوصية المقيدة بالحوكمة).`;

    const result = await generateWithFlashFallback(ai, {
      contents: `طلب التحليل والتنفيذ:\n${params.prompt}\n\nلقطة حالة المؤسسة الحالية:\n${JSON.stringify(params.contextSnapshot, null, 2)}`,
      systemInstruction,
      lowLatency: false,
    });

    const latencyMs = Date.now() - start;
    const text = result.text || 'لم يُرجع المحرك مخرجات نصية.';

    clearSystemOfflineIfNeeded();

    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'CONNECTED', last_successful_check = ?, last_error = NULL, latency_ms = ?, data_freshness = 'REALTIME_AI', health_status = 'HEALTHY', updated_at = ?
       WHERE service_key = 'agent_services'`
    ).run(now, latencyMs, now);

    db.prepare(
      `UPDATE agents SET status = 'ACTIVE', last_report = ?, task_count = task_count + 1, last_updated = ? WHERE id = ?`
    ).run(text.slice(0, 180), now, params.agentId);

    return {
      ok: true,
      configured: true,
      model: result.model,
      text,
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const message = err instanceof Error ? err.message : 'فشل الاتصال بمحرك Gemini AI';
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'DISCONNECTED', last_error = ?, latency_ms = ?, health_status = 'ERROR', updated_at = ?
       WHERE service_key = 'agent_services'`
    ).run(message, latencyMs, now);

    return {
      ok: false,
      configured: true,
      error: message,
      latencyMs,
    };
  }
}

export async function probeGeminiConnectivity(): Promise<{
  connected: boolean;
  configured: boolean;
  model?: string;
  latencyMs: number;
  error?: string;
}> {
  const start = Date.now();
  const apiKey = getConfiguredGeminiApiKey();
  const now = new Date().toISOString();

  if (!apiKey) {
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'NOT_CONFIGURED', last_error = 'GEMINI_API_KEY غير مهيأ', latency_ms = ?, health_status = 'UNCONFIGURED', updated_at = ?
       WHERE service_key = 'agent_services'`
    ).run(Date.now() - start, now);
    return { connected: false, configured: false, latencyMs: Date.now() - start, error: 'GEMINI_API_KEY غير مهيأ' };
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const result = await generateWithFlashFallback(ai, {
      contents: 'Respond with OK only.',
      lowLatency: true,
    });
    const latencyMs = Date.now() - start;

    clearSystemOfflineIfNeeded();

    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'CONNECTED', last_successful_check = ?, last_error = NULL, latency_ms = ?, data_freshness = 'REALTIME_AI', health_status = 'HEALTHY', updated_at = ?
       WHERE service_key = 'agent_services'`
    ).run(now, latencyMs, now);
    return { connected: true, configured: true, model: result.model, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const message = err instanceof Error ? err.message : 'فشل الفحص';
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'DISCONNECTED', last_error = ?, latency_ms = ?, health_status = 'ERROR', updated_at = ?
       WHERE service_key = 'agent_services'`
    ).run(message, latencyMs, now);
    return { connected: false, configured: true, latencyMs, error: message };
  }
}
