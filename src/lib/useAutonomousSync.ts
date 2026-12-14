import { useEffect, useRef } from 'react';

export const AUTONOMOUS_SYNC_EVENT = 'supreme:autonomous-cycle-sync';

export interface AutonomousSyncEventDetail {
  cycleId?: string;
  completedAt?: string;
  syncedAt?: string;
  openPositionsCount?: number;
  reason?: 'POLL_CYCLE_CHANGED' | 'MANUAL_RUN' | 'TOGGLED' | 'AUTO_CLOSED_TRADE';
}

let latestSyncToken = '';

export function emitAutonomousSync(detail: AutonomousSyncEventDetail = {}): void {
  if (typeof window === 'undefined') return;
  latestSyncToken = `${detail.cycleId || ''}|${detail.completedAt || ''}|${detail.syncedAt || ''}|${Date.now()}`;
  window.dispatchEvent(new CustomEvent<AutonomousSyncEventDetail>(AUTONOMOUS_SYNC_EVENT, { detail }));
}

/**
 * Automatically invokes the active page's silent background reload callback
 * whenever the 5-minute autonomous engine cycle (or manual cycle / auto SL-TP close) completes.
 */
export function useAutonomousSync(onRefresh: () => unknown): void {
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  const lastHandledTokenRef = useRef<string>(latestSyncToken);

  useEffect(() => {
    const runRefresh = () => {
      lastHandledTokenRef.current = latestSyncToken;
      try {
        void Promise.resolve(refreshRef.current()).catch(() => {});
      } catch {
        // Silent background refresh must never crash the active view
      }
    };

    const handleSync = () => {
      runRefresh();
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && latestSyncToken && latestSyncToken !== lastHandledTokenRef.current) {
        runRefresh();
      }
    };

    window.addEventListener(AUTONOMOUS_SYNC_EVENT, handleSync);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener(AUTONOMOUS_SYNC_EVENT, handleSync);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);
}
