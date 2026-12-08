import { GoogleGenAI } from '@google/genai';
import { db } from '../db.ts';

function getConfiguredApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return key;
}

export async function runInstitutionalAgentBriefing(params: {
  agentId: string;
  prompt: string;
  contextSnapshot: Record<string, unknown>;
}): Promise<{
  ok: boolean;
  configured: boolean;
  text?: string;
  error?: string;
  latencyMs: number;
}> {
  const start = Date.now();
  const apiKey = getConfiguredApiKey();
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
      error: 'مفتاح محرك الذكاء الاصطناعي GEMINI_API_KEY غير مهيأ في إعدادات الخادم (Secrets).',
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

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `طلب التحليل والتنفيذ:\n${params.prompt}\n\nلقطة حالة المؤسسة الحالية:\n${JSON.stringify(params.contextSnapshot, null, 2)}`,
      config: {
        systemInstruction,
      },
    });

    const latencyMs = Date.now() - start;
    const text = response.text?.trim() || 'لم يُرجع المحرك مخرجات نصية.';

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
  latencyMs: number;
  error?: string;
}> {
  const start = Date.now();
  const apiKey = getConfiguredApiKey();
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
    await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: 'Respond with OK only.',
    });
    const latencyMs = Date.now() - start;
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'CONNECTED', last_successful_check = ?, last_error = NULL, latency_ms = ?, health_status = 'HEALTHY', updated_at = ?
       WHERE service_key = 'agent_services'`
    ).run(now, latencyMs, now);
    return { connected: true, configured: true, latencyMs };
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
