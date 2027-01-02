import type { AuthSessionResponse, WorkspaceState } from '../types';

// In-memory access token store (never persisted in localStorage/sessionStorage; refresh cookie is HttpOnly)
let authTokenMemory: string | null = null;
let tokenExpiresAtMemory: number | null = null;
let inflightRefreshPromise: Promise<AuthSessionResponse | null> | null = null;

type SessionUpdatedHandler = (payload: AuthSessionResponse) => void;
type SessionExpiredHandler = (reason: string) => void;

let onSessionUpdatedHandler: SessionUpdatedHandler | null = null;
let onSessionExpiredHandler: SessionExpiredHandler | null = null;

const PROACTIVE_REFRESH_WINDOW_MS = 1000 * 60 * 10; // Refresh automatically when < 10 minutes remain

export function setSessionToken(token: string | null, expiresAtIso?: string | null): void {
  authTokenMemory = token;
  if (token && expiresAtIso) {
    const parsed = Date.parse(expiresAtIso);
    tokenExpiresAtMemory = Number.isFinite(parsed) ? parsed : null;
  } else {
    tokenExpiresAtMemory = null;
  }
}

export function getSessionToken(): string | null {
  return authTokenMemory;
}

export function getSessionTokenExpiresAt(): number | null {
  return tokenExpiresAtMemory;
}

export function shouldProactivelyRefreshToken(): boolean {
  if (!authTokenMemory || !tokenExpiresAtMemory) return false;
  return tokenExpiresAtMemory - Date.now() <= PROACTIVE_REFRESH_WINDOW_MS;
}

export function setOnSessionUpdated(handler: SessionUpdatedHandler | null): void {
  onSessionUpdatedHandler = handler;
}

export function setOnSessionExpired(handler: SessionExpiredHandler | null): void {
  onSessionExpiredHandler = handler;
}

async function parseApiJson<T>(res: Response, path: string): Promise<T> {
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    const text = await res.text().catch(() => '');
    throw new Error(
      `استجابة غير صالحة من الخادم (${res.status}) للمسار ${path}: ${text.slice(0, 80) || 'ليست JSON'}`
    );
  }
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `خطأ في الخادم (${res.status})`);
  }
  return data;
}

export async function refreshAccessToken(): Promise<AuthSessionResponse | null> {
  if (inflightRefreshPromise) {
    return inflightRefreshPromise;
  }

  inflightRefreshPromise = (async () => {
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'SupremeGoldClient',
        },
      });
      if (!res.ok) {
        return null;
      }
      const data = await parseApiJson<AuthSessionResponse>(res, '/api/auth/refresh');
      if (data.token) {
        setSessionToken(data.token, data.expiresAt);
        onSessionUpdatedHandler?.(data);
        return data;
      }
      return null;
    } catch {
      return null;
    } finally {
      inflightRefreshPromise = null;
    }
  })();

  return inflightRefreshPromise;
}

export async function restoreAuthSession(): Promise<
  | ({ authenticated: true } & AuthSessionResponse)
  | { authenticated: false }
> {
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch('/api/auth/session/restore', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'SupremeGoldClient',
        },
      });
      if (res.status === 503 && attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        continue;
      }
      if (!res.ok) return { authenticated: false };
      const data = await parseApiJson<
        | ({ authenticated: true } & AuthSessionResponse)
        | { authenticated: false }
      >(res, '/api/auth/session/restore');
      if (data.authenticated && 'token' in data && data.token) {
        setSessionToken(data.token, data.expiresAt);
        return data;
      }
      return { authenticated: false };
    } catch {
      return { authenticated: false };
    }
  }
  return { authenticated: false };
}

export async function logoutAuthSession(): Promise<void> {
  const token = authTokenMemory;
  setSessionToken(null, null);
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SupremeGoldClient',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  } catch {
    // Best-effort server logout
  }
}

export async function persistWorkspaceState(patch: {
  lastPage?: string;
  activeFilters?: Record<string, unknown>;
  draftState?: Record<string, unknown>;
  preferences?: Record<string, unknown>;
  lastTransactionId?: string | null;
}): Promise<WorkspaceState | null> {
  if (!authTokenMemory) return null;
  try {
    return await apiRequest<WorkspaceState>('/api/workspace/state', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  } catch {
    return null;
  }
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const isAuthEndpoint = path.startsWith('/api/auth/');

  if (!isAuthEndpoint && authTokenMemory && shouldProactivelyRefreshToken()) {
    await refreshAccessToken();
  }

  const performFetch = async (): Promise<Response> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'SupremeGoldClient',
      ...((options.headers as Record<string, string>) || {}),
    };
    if (authTokenMemory) {
      headers.Authorization = `Bearer ${authTokenMemory}`;
    }
    return fetch(path, {
      ...options,
      credentials: 'include',
      headers,
    });
  };

  let res = await performFetch();

  if (res.status === 401 && !isAuthEndpoint) {
    const refreshed = await refreshAccessToken();
    if (refreshed?.token) {
      res = await performFetch();
    } else {
      const hadSession = Boolean(authTokenMemory);
      setSessionToken(null, null);
      if (hadSession) {
        onSessionExpiredHandler?.('انتهت صلاحية جلسة المصادقة، وتم الاحتفاظ بصفحتك وبياناتك الحالية.');
      }
    }
  }

  return parseApiJson<T>(res, path);
}

export function fetchLearningOverview(mindId?: string) {
  const qs = mindId ? `?mindId=${encodeURIComponent(mindId)}` : '';
  return apiRequest<import('../types').LearningOverviewResponse>(`/api/learning/overview${qs}`);
}

export function fetchLearningMindDetail(mindId: string) {
  return apiRequest<import('../types').LearningMindDetailResponse>(`/api/learning/minds/${encodeURIComponent(mindId)}`);
}

export function validateLearningMind(mindId: string, candidateVersionId?: string) {
  return apiRequest<{ validationRun: import('../types').MindValidationRunUi; mind: import('../types').LearningMindSummaryUi }>(
    `/api/learning/minds/${encodeURIComponent(mindId)}/validate`,
    {
      method: 'POST',
      body: JSON.stringify({ candidateVersionId }),
    }
  );
}

export function challengeLearningMind(mindId: string, candidateVersionId?: string) {
  return apiRequest<{ challengerReview: import('../types').MindChallengerReviewUi; mind: import('../types').LearningMindSummaryUi }>(
    `/api/learning/minds/${encodeURIComponent(mindId)}/challenge`,
    {
      method: 'POST',
      body: JSON.stringify({ candidateVersionId }),
    }
  );
}

export function runLearningDriftCheck(mindId?: string) {
  return apiRequest<{ checkedAt: string; events: import('../types').MindDriftEventUi[] }>('/api/learning/drift-check', {
    method: 'POST',
    body: JSON.stringify(mindId ? { mindId } : {}),
  });
}

export function fetchLearningMemory(params?: { mindId?: string; category?: string }) {
  const sp = new URLSearchParams();
  if (params?.mindId) sp.set('mindId', params.mindId);
  if (params?.category && params.category !== 'ALL') sp.set('category', params.category);
  const qs = sp.toString() ? `?${sp.toString()}` : '';
  return apiRequest<{ categories: string[]; records: import('../types').MindLearningMemoryUi[] }>(
    `/api/learning/memory${qs}`
  );
}

export function rollbackLearningMind(mindId: string, reason: string) {
  return apiRequest<{ action: string; rolledBack: boolean; reasons: string[] }>(
    `/api/learning/minds/${encodeURIComponent(mindId)}/rollback`,
    {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }
  );
}

export function evaluateLearningPromotions() {
  return apiRequest<{ evaluated: number; promotedCount: number; evaluatedAt: string; results: Array<Record<string, unknown>> }>(
    '/api/learning/evaluate-promotions',
    {
      method: 'POST',
    }
  );
}

export function resumeLearningCandidate(mindId: string, reason?: string) {
  return apiRequest<{
    resumed: boolean;
    mindId: string;
    candidate: import('../types').MindWeightVersionUi | null;
    reason: string;
    mind: import('../types').LearningMindSummaryUi;
  }>(`/api/learning/minds/${encodeURIComponent(mindId)}/resume`, {
    method: 'POST',
    body: JSON.stringify(reason ? { reason } : {}),
  });
}

export function requeueOutboxEntries() {
  return apiRequest<{ requeuedCount: number; outboxStats: any }>(
    '/api/learning/outbox/requeue',
    {
      method: 'POST',
    }
  );
}

