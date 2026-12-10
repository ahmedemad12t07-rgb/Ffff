import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor } from '../types.ts';
import { buildEngineResult } from './engineHelpers.ts';

export interface NewsAwareExitInput {
  barTs: number;
  emp008FeedConfigured: boolean;
  scheduledEvents?: Array<{ ts: number; currency: string; impact: 'HIGH' | 'MEDIUM' | 'LOW'; title: string }>;
  preNewsBlockMinutes?: number;
}

export interface NewsAwareExitOutput {
  newsContextStatus: 'AVAILABLE' | 'UNAVAILABLE_NO_EMP008_FEED';
  shouldExitOrBlockEntry: boolean;
  matchedEventTitle: string | null;
}

export const E22NewsAwareExitEngine: Emp007EngineDescriptor<NewsAwareExitInput, NewsAwareExitOutput> = {
  engineId: 'E22_NEWS_EXIT',
  engineCode: '22',
  unit: 'UNIT_C_TRADE_MGMT',
  engineName: '22 News-Aware Exit Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Consumes authorized EMP-008/institutional economic calendar without building a competing news database; discloses UNAVAILABLE when unconfigured.',
  inputSchema: { barTs: 'number', emp008FeedConfigured: 'boolean', scheduledEvents: 'Array?', preNewsBlockMinutes: 'number?' },
  validationRules: ['Never fabricates news events when EMP-008 source is unconfigured'],
  outputSchema: { newsContextStatus: 'string', shouldExitOrBlockEntry: 'boolean', matchedEventTitle: 'string|null' },
  errorStates: ['ERR_INVALID_NEWS_TS'],
  testCoverage: ['T22'],
  dependencies: ['EMP-008_NEWS_CONTRACT'],
  validateInput(input) {
    if (!Number.isFinite(input.barTs) || input.barTs <= 0) {
      return [{ code: 'ERR_INVALID_NEWS_TS', field: 'barTs', message: 'Valid barTs required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    if (!input.emp008FeedConfigured && (!input.scheduledEvents || input.scheduledEvents.length === 0)) {
      return buildEngineResult(
        this,
        'EXECUTED',
        {
          newsContextStatus: 'UNAVAILABLE_NO_EMP008_FEED',
          shouldExitOrBlockEntry: false,
          matchedEventTitle: null,
        },
        [],
        ['EMP-008 external macro/news feed is NOT CONFIGURED; news-aware pre-release exits are skipped with explicit limitation.']
      );
    }
    const windowMs = (input.preNewsBlockMinutes ?? 30) * 60_000;
    const hit = (input.scheduledEvents || []).find(
      (ev) => ev.impact === 'HIGH' && ev.currency === 'USD' && Math.abs(ev.ts - input.barTs) <= windowMs
    );
    return buildEngineResult(this, 'EXECUTED', {
      newsContextStatus: 'AVAILABLE',
      shouldExitOrBlockEntry: Boolean(hit),
      matchedEventTitle: hit ? hit.title : null,
    });
  },
};
