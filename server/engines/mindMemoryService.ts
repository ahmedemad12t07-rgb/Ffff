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
  initialStatus?: MindMemoryEvidenceStatus;
  payload?: Record<string, unknown>;
}

export function recordInstitutionalLesson(input: RecordLessonInput): MindLearningMemoryRecord {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(input.mindId);
  const memoryType = input.category;
  const existing = getMindLearningMemory(safeMind, memoryType, input.memoryKey);

  const prevPayload = (existing?.memoryValue ?? {}) as Record<string, unknown>;
  const prevRep = Number(prevPayload.replicationCount ?? 0);

  // Track INDEPENDENT decision/evidence keys separately so duplicate eval IDs of the same trade
  // (e.g. ACTIVE + SHADOW copies sharing sourceDecisionId POS-123) NEVER count as independent replications!
  const prevDecisions = Array.isArray(prevPayload.sourceDecisionIds)
    ? (prevPayload.sourceDecisionIds as string[]).filter((s) => typeof s === 'string' && s.trim())
    : existing?.sourceDecisionId
      ? [existing.sourceDecisionId]
      : [];
  const decisionSet = new Set<string>(prevDecisions);
  const independentKey = input.sourceDecisionId?.trim() || input.evidenceId?.trim() || null;
  const isNewIndependentDecision = !independentKey || !decisionSet.has(independentKey);
  if (independentKey) decisionSet.add(independentKey);
  const sourceDecisionIds = Array.from(decisionSet).slice(-100);
  const replicationCount = isNewIndependentDecision ? prevRep + 1 : Math.max(1, prevRep);
  const independentEvidenceCount = sourceDecisionIds.length;

  const evidenceSet = new Set<string>(existing?.evidenceIds ?? []);
  if (input.evidenceId) evidenceSet.add(input.evidenceId);
  if (input.sourceDecisionId) evidenceSet.add(input.sourceDecisionId);
  if (input.validationRunId) evidenceSet.add(input.validationRunId);
  const evidenceIds = Array.from(evidenceSet);

  const versionSet = new Set<string>(existing?.relatedVersionIds ?? []);
  if (input.versionId) versionSet.add(input.versionId);
  const relatedVersionIds = Array.from(versionSet);

  const nextPolarity = input.polarity ?? (prevPayload.polarity as string) ?? 'NEUTRAL';
  const isObservationOnlyCategory =
    input.category === 'STRATEGY_WEIGHT_LINEAGE' ||
    (input.category === 'EPISODIC_DECISION' && nextPolarity === 'NEUTRAL');

  // Confirm lesson ONLY when:
  // 1) linked to a real validationRunId, OR
  // 2) >= 3 INDEPENDENT source decisions AND non-NEUTRAL polarity AND not an observational lineage/episode log.
  // REJECTED_LESSON / OUTDATED_KNOWLEDGE are never auto-confirmed.
  const hasRealValidationLink = Boolean(input.validationRunId || prevPayload.validationRunId);
  const qualifiesByIndependentReplications =
    !isObservationOnlyCategory &&
    nextPolarity !== 'NEUTRAL' &&
    independentEvidenceCount >= 3 &&
    replicationCount >= 3;
  const existingStatus = existing?.evidenceStatus;
  let evidenceStatus: MindMemoryEvidenceStatus =
    existingStatus === 'REJECTED_LESSON' || existingStatus === 'OUTDATED_KNOWLEDGE'
      ? existingStatus
      : hasRealValidationLink || qualifiesByIndependentReplications
        ? 'CONFIRMED_LESSON'
        : isObservationOnlyCategory
          ? 'OBSERVATION'
          : input.initialStatus ?? existingStatus ?? 'HYPOTHESIS';

  const nowIso = new Date().toISOString();
  const expiresAt = input.expiresAt !== undefined ? input.expiresAt : existing?.expiresAt ?? null;
  const staleFlag = Boolean(expiresAt && Date.parse(expiresAt) < Date.parse(nowIso));
  if (staleFlag && evidenceStatus !== 'REJECTED_LESSON') {
    evidenceStatus = 'OUTDATED_KNOWLEDGE';
  }

  // Detect contradiction strictly against active, non-stale, non-rejected, non-neutral lessons
  const siblings = listMindLearningMemory(safeMind, memoryType);
  let conflictFlag = Boolean(existing?.conflictFlag);
  if (nextPolarity === 'POSITIVE' || nextPolarity === 'NEGATIVE') {
    for (const s of siblings) {
      if (s.memoryKey === input.memoryKey) continue;
      if (s.staleFlag || s.evidenceStatus === 'REJECTED_LESSON' || s.evidenceStatus === 'OUTDATED_KNOWLEDGE') continue;
      const sameRegime = !input.regime || !s.regime || s.regime === input.regime;
      const sibPolarity = String((s.memoryValue as Record<string, unknown>)?.polarity || 'NEUTRAL');
      if (
        sameRegime &&
        ((nextPolarity === 'POSITIVE' && sibPolarity === 'NEGATIVE') ||
          (nextPolarity === 'NEGATIVE' && sibPolarity === 'POSITIVE'))
      ) {
        conflictFlag = true;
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
      sourceDecisionIds,
      independentEvidenceCount,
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

      const isInactive =
        expired ||
        a.evidenceStatus === 'REJECTED_LESSON' ||
        a.evidenceStatus === 'OUTDATED_KNOWLEDGE' ||
        (aPol !== 'POSITIVE' && aPol !== 'NEGATIVE');

      if (!isInactive) {
        for (let j = 0; j < records.length; j++) {
          if (i === j) continue;
          const b = records[j];
          if (a.memoryCategory !== b.memoryCategory) continue;
          if (
            b.staleFlag ||
            b.evidenceStatus === 'REJECTED_LESSON' ||
            b.evidenceStatus === 'OUTDATED_KNOWLEDGE'
          ) {
            continue;
          }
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
      }

      if (hasConflict) conflictsFlagged += 1;
      if (expired) staleFlagged += 1;

      if (hasConflict !== Boolean(a.conflictFlag) || expired !== Boolean(a.staleFlag)) {
        const currentStatus: MindMemoryEvidenceStatus = a.evidenceStatus ?? 'HYPOTHESIS';
        const nextStatus: MindMemoryEvidenceStatus =
          expired && currentStatus !== 'REJECTED_LESSON' ? 'OUTDATED_KNOWLEDGE' : currentStatus;
        saveMindLearningMemory(m, a.memoryType, a.memoryKey, a.memoryValue, undefined, {
          memoryCategory: a.memoryCategory,
          evidenceStatus: nextStatus,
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

export function reclassifyMindMemoryStatus(params: {
  mindId: LearningMindId;
  category: MindMemoryCategory;
  memoryKey: string;
  targetStatus: MindMemoryEvidenceStatus;
  reason: string;
  actorId: string;
  validationRunId?: string | null;
}): MindLearningMemoryRecord | null {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(params.mindId);
  const existing = getMindLearningMemory(safeMind, params.category, params.memoryKey);
  if (!existing) return null;

  // Prevent promoting HYPOTHESIS/OBSERVATION directly to CONFIRMED_LESSON without verifiable independent evidence
  const storedDecisions = Array.isArray(existing.memoryValue?.sourceDecisionIds)
    ? (existing.memoryValue.sourceDecisionIds as string[]).length
    : existing.sourceDecisionId
      ? 1
      : 0;
  const distinctEvidenceCount = Math.max(storedDecisions, existing.evidenceIds?.length ?? 0);
  if (
    params.targetStatus === 'CONFIRMED_LESSON' &&
    !params.validationRunId &&
    distinctEvidenceCount < 3
  ) {
    throw new Error(
      'MEMORY_CONFIRMATION_BLOCKED: لا يمكن ترقية الذاكرة إلى CONFIRMED_LESSON دون validationRunId أو >=3 أدلة مستقلة موثقة.'
    );
  }

  const nowIso = new Date().toISOString();
  const nextVal = {
    ...(existing.memoryValue ?? {}),
    reclassificationHistory: [
      ...(Array.isArray(existing.memoryValue?.reclassificationHistory)
        ? (existing.memoryValue.reclassificationHistory as unknown[])
        : []),
      {
        from: existing.evidenceStatus,
        to: params.targetStatus,
        reason: params.reason,
        actorId: params.actorId,
        at: nowIso,
      },
    ].slice(-20),
    validationRunId: params.validationRunId ?? existing.memoryValue?.validationRunId ?? null,
  };

  return saveMindLearningMemory(safeMind, existing.memoryType, existing.memoryKey, nextVal, undefined, {
    memoryCategory: existing.memoryCategory,
    evidenceStatus: params.targetStatus,
    confidence:
      params.targetStatus === 'REJECTED_LESSON' || params.targetStatus === 'OUTDATED_KNOWLEDGE'
        ? Math.min(existing.confidence ?? 0.5, 0.25)
        : params.targetStatus === 'CONFIRMED_LESSON' || params.targetStatus === 'VERIFIED_FACT'
          ? Math.max(existing.confidence ?? 0.5, 0.8)
          : existing.confidence,
    regime: existing.regime,
    sessionName: existing.sessionName,
    errorClass: existing.errorClass,
    sourceDecisionId: existing.sourceDecisionId,
    relatedVersionIds: existing.relatedVersionIds,
    evidenceIds: params.validationRunId
      ? Array.from(new Set([...(existing.evidenceIds ?? []), params.validationRunId]))
      : existing.evidenceIds,
    expiresAt: existing.expiresAt,
    conflictFlag: existing.conflictFlag,
    staleFlag: params.targetStatus === 'OUTDATED_KNOWLEDGE' ? true : existing.staleFlag,
  });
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
  includeRejected?: boolean;
  trackReuse?: boolean;
  limit?: number;
}): MindLearningMemoryRecord[] {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(query.mindId);
  const nowMs = Date.now();
  const raw = listMindLearningMemory(safeMind, query.category);

  type ScoredMemory = { item: MindLearningMemoryRecord; relevance: number };

  const statusRank: Record<MindMemoryEvidenceStatus, number> = {
    CONFIRMED_LESSON: 45,
    VERIFIED_FACT: 40,
    OBSERVATION: 22,
    HYPOTHESIS: 15,
    OUTDATED_KNOWLEDGE: 2,
    REJECTED_LESSON: 0,
  };

  const scored = raw
    .map((item): ScoredMemory | null => {
      if (query.evidenceStatus && item.evidenceStatus !== query.evidenceStatus) return null;
      if (item.evidenceStatus === 'REJECTED_LESSON' && !query.includeRejected && !query.evidenceStatus) return null;
      if (query.includeConflicted === false && item.conflictFlag) return null;
      const isExpired = Boolean(item.expiresAt && Date.parse(item.expiresAt) < nowMs);
      const stale = Boolean(item.staleFlag || isExpired || item.evidenceStatus === 'OUTDATED_KNOWLEDGE');
      if (stale && !query.includeStale && !query.evidenceStatus) return null;

      const effectiveStatus: MindMemoryEvidenceStatus = item.evidenceStatus ?? 'HYPOTHESIS';
      let relevance = statusRank[effectiveStatus] ?? 10;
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

  const selected = scored.slice(0, Math.max(1, Math.min(100, query.limit ?? 20))).map((s) => s.item);

  if (query.trackReuse && selected.length > 0) {
    const nowIso = new Date(nowMs).toISOString();
    for (const item of selected) {
      try {
        const prevCount = Number(item.memoryValue?.retrievalCount ?? 0);
        const updatedVal = {
          ...(item.memoryValue ?? {}),
          retrievalCount: prevCount + 1,
          lastRetrievedAt: nowIso,
        };
        item.memoryValue = updatedVal;
        saveMindLearningMemory(safeMind, item.memoryType, item.memoryKey, updatedVal, undefined, {
          memoryCategory: item.memoryCategory,
          evidenceStatus: item.evidenceStatus,
          confidence: item.confidence,
          regime: item.regime,
          sessionName: item.sessionName,
          errorClass: item.errorClass,
          sourceDecisionId: item.sourceDecisionId,
          relatedVersionIds: item.relatedVersionIds,
          evidenceIds: item.evidenceIds,
          expiresAt: item.expiresAt,
          conflictFlag: item.conflictFlag,
          staleFlag: item.staleFlag,
          // Read-only retrieval tracking must never flood pg_mind_sync_outbox on every autonomous cycle
          skipOutbox: true,
        });
      } catch {
        // non-fatal reuse tracking error
      }
    }
  }

  return selected;
}

export interface MindMemoryContextHints {
  mindId: LearningMindId;
  retrievedCount: number;
  confirmedCount: number;
  verifiedFactCount: number;
  decisionUsedCount: number;
  conflictCount: number;
  staleCount: number;
  /** Bounded advisory confidence nudge strictly from verified CONFIRMED_LESSON / VERIFIED_FACT records */
  advisoryConfidenceDelta: number;
  appliedMemoryIds: string[];
  hasBlockingConflict: boolean;
}

/**
 * Connects institutional mind memory directly into active decision pipelines.
 * Never bypasses MGR-003/MGR-004 hard governance; hypotheses never alter decision confidence.
 * Separates passive retrievalCount from active decisionUsageCount (only active verified lessons).
 */
export function buildMindMemoryContextHints(params: {
  mindId: LearningMindId;
  regime?: string | null;
  sessionName?: string | null;
  limit?: number;
  trackReuse?: boolean;
}): MindMemoryContextHints {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(params.mindId);
  const scan = detectAndFlagMemoryConflicts(safeMind);
  const retrieved = retrieveContextualMindMemory({
    mindId: safeMind,
    regime: params.regime ?? null,
    sessionName: params.sessionName ?? null,
    includeConflicted: true,
    includeStale: false,
    includeRejected: false,
    trackReuse: params.trackReuse ?? false,
    limit: params.limit ?? 8,
  });

  const confirmed = retrieved.filter((r) => r.evidenceStatus === 'CONFIRMED_LESSON' && !r.conflictFlag && !r.staleFlag);
  const verifiedFacts = retrieved.filter((r) => r.evidenceStatus === 'VERIFIED_FACT' && !r.conflictFlag && !r.staleFlag);
  const conflicts = retrieved.filter((r) => r.conflictFlag);

  let delta = 0;
  let decisionUsedCount = 0;
  const nowIso = new Date().toISOString();
  for (const item of [...confirmed, ...verifiedFacts]) {
    const pol = String(item.memoryValue?.polarity || 'NEUTRAL');
    const weight = item.evidenceStatus === 'CONFIRMED_LESSON' ? 1.5 : 1.0;
    if (pol === 'NEGATIVE') {
      delta -= weight;
      decisionUsedCount += 1;
    } else if (pol === 'POSITIVE') {
      delta += weight * 0.75;
      decisionUsedCount += 1;
    }

    if (params.trackReuse && (pol === 'NEGATIVE' || pol === 'POSITIVE')) {
      try {
        const prevUsage = Number(item.memoryValue?.decisionUsageCount ?? 0);
        const updatedVal = {
          ...(item.memoryValue ?? {}),
          decisionUsageCount: prevUsage + 1,
          lastDecisionUsedAt: nowIso,
        };
        item.memoryValue = updatedVal;
        saveMindLearningMemory(safeMind, item.memoryType, item.memoryKey, updatedVal, undefined, {
          memoryCategory: item.memoryCategory,
          evidenceStatus: item.evidenceStatus,
          confidence: item.confidence,
          regime: item.regime,
          sessionName: item.sessionName,
          errorClass: item.errorClass,
          sourceDecisionId: item.sourceDecisionId,
          relatedVersionIds: item.relatedVersionIds,
          evidenceIds: item.evidenceIds,
          expiresAt: item.expiresAt,
          conflictFlag: item.conflictFlag,
          staleFlag: item.staleFlag,
          skipOutbox: true,
        });
      } catch {
        // non-fatal decision usage counter error
      }
    }
  }
  const advisoryConfidenceDelta = Number(Math.max(-4, Math.min(3, delta)).toFixed(2));

  return {
    mindId: safeMind,
    retrievedCount: retrieved.length,
    confirmedCount: confirmed.length,
    verifiedFactCount: verifiedFacts.length,
    decisionUsedCount,
    conflictCount: conflicts.length,
    staleCount: scan.staleFlagged,
    advisoryConfidenceDelta,
    appliedMemoryIds: retrieved.map((r) => r.id),
    hasBlockingConflict: conflicts.some((c) => c.evidenceStatus === 'CONFIRMED_LESSON'),
  };
}
