/**
 * Bounded in-memory sliding-window rate limiter.
 * Prunes expired keys opportunistically and enforces a hard entry cap to prevent unbounded memory growth.
 */
export function createBoundedRateLimiter(opts?: {
  windowMs?: number;
  maxEntries?: number;
}): {
  allow: (actorId: string, maxPerWindow: number) => boolean;
  size: () => number;
  prune: (now?: number) => number;
} {
  const windowMs = Math.max(1_000, opts?.windowMs ?? 60_000);
  const maxEntries = Math.max(64, opts?.maxEntries ?? 2_000);
  const buckets = new Map<string, number[]>();

  function prune(now = Date.now()): number {
    let removed = 0;
    for (const [key, timestamps] of buckets.entries()) {
      const fresh = timestamps.filter((t) => now - t < windowMs);
      if (fresh.length === 0) {
        buckets.delete(key);
        removed += 1;
      } else if (fresh.length !== timestamps.length) {
        buckets.set(key, fresh);
      }
    }
    if (buckets.size > maxEntries) {
      const overflow = buckets.size - maxEntries;
      let dropped = 0;
      for (const oldestKey of buckets.keys()) {
        buckets.delete(oldestKey);
        removed += 1;
        dropped += 1;
        if (dropped >= overflow) break;
      }
    }
    return removed;
  }

  function allow(actorId: string, maxPerWindow: number): boolean {
    const now = Date.now();
    if (buckets.size >= maxEntries) {
      prune(now);
    }
    const key = String(actorId || 'UNKNOWN').slice(0, 160);
    const prev = (buckets.get(key) || []).filter((t) => now - t < windowMs);
    if (prev.length >= maxPerWindow) {
      buckets.set(key, prev);
      return false;
    }
    prev.push(now);
    buckets.delete(key);
    if (buckets.size >= maxEntries) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey !== undefined) buckets.delete(oldestKey);
    }
    buckets.set(key, prev);
    return true;
  }

  return {
    allow,
    size: () => buckets.size,
    prune,
  };
}
