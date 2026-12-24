import { isOfflineBuildMode } from '../../../server/offlineMode.ts';

export interface PythonWorkerBridgeStatus {
  configured: boolean;
  reachable: boolean;
  status: 'CONNECTED' | 'DEGRADED_UNCONFIGURED' | 'DEGRADED_UNREACHABLE' | 'SSRF_BLOCKED';
  workerUrlRedacted: string | null;
  detail: string;
}

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  '100.100.100.200',
]);

export function validatePythonWorkerUrl(rawUrl: string): { valid: boolean; reason?: string; parsed?: URL } {
  try {
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return { valid: false, reason: 'SSRF_BLOCKED: Only http/https protocols permitted.' };
    }
    const host = parsed.hostname.toLowerCase();
    if (BLOCKED_METADATA_HOSTS.has(host) || host.startsWith('169.254.')) {
      return { valid: false, reason: `SSRF_BLOCKED: Metadata / link-local host ${host} forbidden.` };
    }
    // Enforce allowlisted hosts via EMP005_PYTHON_ALLOWED_HOSTS if configured, or localhost/https
    const allowEnv = process.env.EMP005_PYTHON_ALLOWED_HOSTS?.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (allowEnv && allowEnv.length > 0 && !allowEnv.includes(host)) {
      return { valid: false, reason: `SSRF_BLOCKED: Host ${host} not in EMP005_PYTHON_ALLOWED_HOSTS.` };
    }
    if (parsed.protocol === 'http:' && !['127.0.0.1', 'localhost', '::1'].includes(host) && !host.endsWith('.internal')) {
      return { valid: false, reason: 'SSRF_BLOCKED: Non-local worker URL must use HTTPS.' };
    }
    return { valid: true, parsed };
  } catch {
    return { valid: false, reason: 'INVALID_URL_FORMAT' };
  }
}

export async function probeEmp005PythonWorker(overrideUrl?: string): Promise<PythonWorkerBridgeStatus> {
  const rawUrl = (overrideUrl ?? process.env.EMP005_PYTHON_WORKER_URL ?? '').trim();
  if (!rawUrl) {
    return {
      configured: false,
      reachable: false,
      status: 'DEGRADED_UNCONFIGURED',
      workerUrlRedacted: null,
      detail: 'DEGRADED – PYTHON SERVICE UNAVAILABLE: EMP005_PYTHON_WORKER_URL is not configured. Node.js does not pretend Python executes locally.',
    };
  }

  const check = validatePythonWorkerUrl(rawUrl);
  if (!check.valid || !check.parsed) {
    return {
      configured: true,
      reachable: false,
      status: 'SSRF_BLOCKED',
      workerUrlRedacted: rawUrl.slice(0, 48),
      detail: check.reason || 'SSRF_BLOCKED',
    };
  }

  if (isOfflineBuildMode()) {
    return {
      configured: true,
      reachable: false,
      status: 'DEGRADED_UNREACHABLE',
      workerUrlRedacted: check.parsed.origin,
      detail: 'OFFLINE_BUILD_MODE = true: External Python worker HTTP calls are paused during build phase (URL & token preserved).',
    };
  }

  const token = process.env.EMP005_PYTHON_WORKER_TOKEN?.trim() || '';
  if (!token) {
    return {
      configured: true,
      reachable: false,
      status: 'DEGRADED_UNCONFIGURED',
      workerUrlRedacted: check.parsed.origin,
      detail: 'DEGRADED – MISSING TOKEN: EMP005_PYTHON_WORKER_TOKEN is required before contacting the Python worker.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const target = `${check.parsed.origin}/health`;
    const res = await fetch(target, {
      method: 'GET',
      headers: { 'X-EMP005-INTERNAL-TOKEN': token },
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        configured: true,
        reachable: false,
        status: 'DEGRADED_UNREACHABLE',
        workerUrlRedacted: check.parsed.origin,
        detail: `DEGRADED – PYTHON SERVICE RETURNED HTTP ${res.status}`,
      };
    }

    return {
      configured: true,
      reachable: true,
      status: 'CONNECTED',
      workerUrlRedacted: check.parsed.origin,
      detail: 'Connected to standalone FastAPI Python Quant Engine (NumPy/Pandas/SciPy/Statsmodels).',
    };
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      status: 'DEGRADED_UNREACHABLE',
      workerUrlRedacted: check.parsed.origin,
      detail: `DEGRADED – PYTHON SERVICE UNREACHABLE (${err instanceof Error ? err.message : 'network error'})`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function callPythonQuantWorker<T = unknown>(
  endpointPath: '/v1/stats/validate' | '/v1/monte-carlo/run' | '/v1/overfitting/dsr-pbo' | '/v1/walk-forward/evaluate' | '/v1/portfolio/correlate',
  payload: Record<string, unknown>
): Promise<{ ok: boolean; status: PythonWorkerBridgeStatus; data?: T }> {
  const probe = await probeEmp005PythonWorker();
  if (!probe.reachable || !probe.workerUrlRedacted || isOfflineBuildMode()) {
    return { ok: false, status: probe };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const token = process.env.EMP005_PYTHON_WORKER_TOKEN?.trim() || '';
    if (!token) {
      return {
        ok: false,
        status: {
          ...probe,
          reachable: false,
          status: 'DEGRADED_UNCONFIGURED',
          detail: 'EMP005_PYTHON_WORKER_TOKEN is required before calling Python worker endpoints.',
        },
      };
    }
    const res = await fetch(`${probe.workerUrlRedacted}${endpointPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-EMP005-INTERNAL-TOKEN': token,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      return {
        ok: false,
        status: { ...probe, reachable: false, status: 'DEGRADED_UNREACHABLE', detail: `Python endpoint ${endpointPath} returned HTTP ${res.status}` },
      };
    }
    const data = (await res.json()) as T;
    return { ok: true, status: probe, data };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      status: {
        ...probe,
        reachable: false,
        status: 'DEGRADED_UNREACHABLE',
        detail: err instanceof Error ? err.message : 'Python worker call failed',
      },
    };
  }
}
