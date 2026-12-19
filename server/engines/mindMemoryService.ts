import {
  assertLearningMindId,
  ensureMindLearningSqliteSchema,
  getMindLearningMemory,
  listMindLearningMemory,
  saveMindLearningMemory,
  type LearningMindId,
  type MindLearningMemoryRecord,
  type MindMemoryCategory,
  type MindMemoryEvidenceStatus,
} from '../persistence/mindLearningPostgres.ts';
import { linkKnowledgeGraphEdge } from './qualityAuditDirectorEngine.ts';

export const ALL_MIND_MEMORY_CATEGORIES: readonly MindMemoryCategory[] = [
  'EPISODIC_DECISION',
  'FAILURE_TAXONOMY',
  'MARKET_REGIME',
  'FEATURE_SIGNAL_PERFORMANCE',
  'CAUSAL_LESSON',
  'COUNTERFACTUAL',
  'STRATEGY_WEIGHT_LINEAGE',
  'GOVERNANCE_SAFETY',
] as const;

export interface RecordLessonInput {
  mindId: LearningMindId;
  category: MindMemoryCategory;
  memoryKey: string;
  title: string;
  summary: string;
  polarity?: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  confidence?: number;
  regime?: string | null;
  sessionName?: string | null;
  errorClass?: string | null;
  sourceDecisionId?: string | null;
  versionId?: string | null;
  evidenceId?: string | null;
  validationRunId?: string | null;
  expiresAt?: string | null;
  payload?: Record<string, unknown>;
}

export function recordInstitutionalLesson(input: RecordLessonInput): MindLearningMemoryRecord {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(input.mindId);
  const memoryType = input.category;
  const existing = getMindLearningMemory(safeMind, memoryType, input.memoryKey);

  const prevPayload = (existing?.memoryValue ?? {}) as Record<string, unknown>;
  const prevRep = Number(prevPayload.replicationCount ?? 0);
  const replicationCount = prevRep + 1;

  const evidenceSet = new Set<string>(existing?.evidenceIds ?? []);
  if (input.evidenceId) evidenceSet.add(input.evidenceId);
  if (input.sourceDecisionId) evidenceSet.add(input.sourceDecisionId);
  if (input.validationRunId) evidenceSet.add(input.validationRunId);
  const evidenceIds = Array.from(evidenceSet);

  const versionSet = new Set<string>(existing?.relatedVersionIds ?? []);
  if (input.versionId) versionSet.add(input.versionId);
  const relatedVersionIds = Array.from(versionSet);

  // Confirm lesson ONLY after >= 3 replications AND verified evidence/validation linkage
  const hasValidationLink = Boolean(input.validationRunId || prevPayload.validationRunId || evidenceIds.length >= 3);
  const evidenceStatus: MindMemoryEvidenceStatus =
    replicationCount >= 3 && hasValidationLink ? 'CONFIRMED_LESSON' : 'HYPOTHESIS';

  const nowIso = new Date().toISOString();
  const expiresAt = input.expiresAt !== undefined ? input.expiresAt : existing?.expiresAt ?? null;
  const staleFlag = Boolean(expiresAt && Date.parse(expiresAt) < Date.parse(nowIso));

  const nextPolarity = input.polarity ?? (prevPayload.polarity as string) ?? 'NEUTRAL';

  // Detect contradiction against other active lessons in the same mind + category + regime
  const siblings = listMindLearningMemory(safeMind, memoryType);
  let conflictFlag = Boolean(existing?.conflictFlag);
  for (const s of siblings) {
    if (s.memoryKey === input.memoryKey) continue;
    const sameRegime = !input.regime || !s.regime || s.regime === input.regime;
    const sibPolarity = String((s.memoryValue as Record<string, unknown>)?.polarity || 'NEUTRAL');
    if (
      sameRegime &&
      ((nextPolarity === 'POSITIVE' && sibPolarity === 'NEGATIVE') ||
        (nextPolarity === 'NEGATIVE' && sibPolarity === 'POSITIVE'))
    ) {
      conflictFlag = true;
      // Flag sibling too
      saveMindLearningMemory(safeMind, s.memoryType, s.memoryKey, s.memoryValue, undefined, {
        memoryCategory: s.memoryCategory,
        evidenceStatus: s.evidenceStatus,
        confidence: s.confidence,
        regime: s.regime,
        sessionName: s.sessionName,
        errorClass: s.errorClass,
        sourceDecisionId: s.sourceDecisionId,
        relatedVersionIds: s.relatedVersionIds,
        evidenceIds: s.evidenceIds,
        expiresAt: s.expiresAt,
        conflictFlag: true,
        staleFlag: s.staleFlag,
      });
    }
  }

  const saved = saveMindLearningMemory(
    safeMind,
    memoryType,
    input.memoryKey,
    {
      title: input.title,
      summary: input.summary,
      polarity: nextPolarity,
      replicationCount,
      validationRunId: input.validationRunId ?? prevPayload.validationRunId ?? null,
      ...(input.payload ?? {}),
    },
    undefined,
    {
      memoryCategory: input.category,
      evidenceStatus,
      confidence:
        input.confidence ??
        Math.min(0.98, Math.max(0.35, 0.4 + replicationCount * 0.12 - (conflictFlag ? 0.15 : 0))),
      regime: input.regime ?? existing?.regime ?? null,
      sessionName: input.sessionName ?? existing?.sessionName ?? null,
      errorClass: input.errorClass ?? existing?.errorClass ?? null,
      sourceDecisionId: input.sourceDecisionId ?? existing?.sourceDecisionId ?? null,
      relatedVersionIds,
      evidenceIds,
      expiresAt,
      conflictFlag,
      staleFlag,
    }
  );

  // Sync confirmed lessons to MGR-004 Knowledge Graph with verifiable evidenceRef
  if (evidenceStatus === 'CONFIRMED_LESSON' && evidenceIds.length > 0) {
    try {
      linkKnowledgeGraphEdge({
        fromType: 'MIND',
        fromId: safeMind,
        relationType: `LEARNED_${input.category}`,
        toType: input.regime ? 'MARKET_REGIME' : 'MEMORY_LESSON',
        toId: input.regime || saved.id,
        evidenceRef: `${saved.id}:${evidenceIds.slice(0, 3).join(',')}`,
      });
    } catch {
      // non-fatal if mgr4_knowledge_graph_edges table not yet initialized
    }
  }

  return saved;
}

export function detectAndFlagMemoryConflicts(mindId?: LearningMindId): {
  scannedCount: number;
  conflictsFlagged: number;
  staleFlagged: number;
} {
  ensureMindLearningSqliteSchema();
  const minds: LearningMindId[] = mindId
    ? [assertLearningMindId(mindId)]
    : ['CEO-001', 'MGR-001', 'MGR-002', 'EMP-005', 'EMP-006', 'EMP-007'];

  const nowMs = Date.now();
  let scannedCount = 0;
  let conflictsFlagged = 0;
  let staleFlagged = 0;

  for (const m of minds) {
    const records = listMindLearningMemory(m);
    scannedCount += records.length;

    for (let i = 0; i < records.length; i++) {
      const a = records[i];
      const expired = Boolean(a.expiresAt && Number.isFinite(Date.parse(a.expiresAt)) && Date.parse(a.expiresAt) < nowMs);
      let hasConflict = false;
      const aPol = String(a.memoryValue?.polarity || 'NEUTRAL');

      for (let j = 0; j < records.length; j++) {
        if (i === j) continue;
        const b = records[j];
        if (a.memoryCategory !== b.memoryCategory) continue;
        const sameRegime = !a.regime || !b.regime || a.regime === b.regime;
        const bPol = String(b.memoryValue?.polarity || 'NEUTRAL');
        if (
          sameRegime &&
          ((aPol === 'POSITIVE' && bPol === 'NEGATIVE') || (aPol === 'NEGATIVE' && bPol === 'POSITIVE'))
        ) {
          hasConflict = true;
          break;
        }
      }

      if (hasConflict) conflictsFlagged += 1;
      if (expired) staleFlagged += 1;

      if (hasConflict !== Boolean(a.conflictFlag) || expired !== Boolean(a.staleFlag)) {
        saveMindLearningMemory(m, a.memoryType, a.memoryKey, a.memoryValue, undefined, {
          memoryCategory: a.memoryCategory,
          evidenceStatus: a.evidenceStatus,
          confidence: a.confidence,
          regime: a.regime,
          sessionName: a.sessionName,
          errorClass: a.errorClass,
          sourceDecisionId: a.sourceDecisionId,
          relatedVersionIds: a.relatedVersionIds,
          evidenceIds: a.evidenceIds,
          expiresAt: a.expiresAt,
          conflictFlag: hasConflict,
          staleFlag: expired,
        });
      }
    }
  }

  return { scannedCount, conflictsFlagged, staleFlagged };
}

export function retrieveContextualMindMemory(query: {
  mindId: LearningMindId;
  category?: MindMemoryCategory;
  regime?: string | null;
  sessionName?: string | null;
  errorClass?: string | null;
  evidenceStatus?: MindMemoryEvidenceStatus;
  includeConflicted?: boolean;
  includeStale?: boolean;
  limit?: number;
}): MindLearningMemoryRecord[] {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(query.mindId);
  const nowMs = Date.now();
  const raw = listMindLearningMemory(safeMind, query.category);

  type ScoredMemory = { item: MindLearningMemoryRecord; relevance: number };

  const scored = raw
    .map((item): ScoredMemory | null => {
      if (query.evidenceStatus && item.evidenceStatus !== query.evidenceStatus) return null;
      if (query.includeConflicted === false && item.conflictFlag) return null;
      const isExpired = Boolean(item.expiresAt && Date.parse(item.expiresAt) < nowMs);
      const stale = Boolean(item.staleFlag || isExpired);
      if (stale && !query.includeStale) return null;

      let relevance = item.evidenceStatus === 'CONFIRMED_LESSON' ? 40 : 15;
      relevance += Math.round((item.confidence ?? 0.5) * 20);
      if (query.regime && item.regime === query.regime) relevance += 25;
      if (query.sessionName && item.sessionName === query.sessionName) relevance += 15;
      if (query.errorClass && item.errorClass === query.errorClass) relevance += 20;
      if (item.conflictFlag) relevance -= 30;
      if (stale) relevance -= 40;

      return { item: { ...item, staleFlag: stale }, relevance };
    })
    .filter((x): x is ScoredMemory => x !== null)
    .sort((a, b) => b.relevance - a.relevance);

  return scored.slice(0, Math.max(1, Math.min(100, query.limit ?? 20))).map((s) => s.item);
}
