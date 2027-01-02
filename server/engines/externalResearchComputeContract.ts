import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CANONICAL_RESEARCH_CODE_VERSION,
  STRICT_GOVERNANCE_THRESHOLDS,
} from './canonicalResearchContract.ts';
import {
  DUKASCOPY_SOURCE_ID,
  getDukascopyFileSha256,
  isDukascopyArchiveAvailable,
  type DukascopyTimeframe,
} from './dukascopyArchiveAdapter.ts';

export const EXTERNAL_RESEARCH_CONTRACT_TYPE = 'SUPREME_EXTERNAL_RESEARCH_RESULT_V1' as const;
export const EXTERNAL_RESEARCH_AUTHORITY = 'EXTERNAL_EVIDENCE_ONLY_NO_APPROVAL' as const;

export type SupportedExternalTimeframe = DukascopyTimeframe;
export type ExternalExecutionMode = 'GITHUB_ACTIONS_ISOLATED_RUNNER' | 'LOCAL_ISOLATED_SANDBOX';
export type ExternalValidationStatus = 'VALID' | 'INVALID' | 'ERROR';

export const EXTERNAL_EXECUTION_BOUNDS = Object.freeze({
  allowedTimeframes: ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'] as const,
  minBatchSize: 1,
  maxBatchSize: 120,
  minMcPaths: 100,
  maxMcPaths: 20_000,
  minBootstrapIterations: 100,
  maxBootstrapIterations: 20_000,
  minSeed: 1,
  maxSeed: 99_999_999,
});

export interface ExternalResearchParameters {
  batchSize: number;
  seed: number;
  mcPaths: number;
  bootstrapIterations: number;
  fastScreenBeforeFullValidation: boolean;
  useCache: boolean;
}

export interface ExternalResearchOutcomeSummary {
  hypothesisId: string;
  experimentId: string | null;
  strategyCode: string;
  family: string;
  configHash: string;
  status: string;
  isTrades: number | null;
  isProfitFactor: number | null;
  oosTrades: number | null;
  oosProfitFactor: number | null;
  oosNetProfit: number | null;
  dsr: number | null;
  dsrMethod: string | null;
  pbo: number | null;
  pboMethod: string | null;
  bhFdrQ: number | null;
  bonferroniP: number | null;
  bootstrapCiLow: number | null;
  mcDd95Pct: number | null;
  walkForward: string | null;
  walkForwardMethod: string | null;
  failureReasons: string[];
}

export interface ExternalResearchResultPayload {
  contractType: typeof EXTERNAL_RESEARCH_CONTRACT_TYPE;
  authority: typeof EXTERNAL_RESEARCH_AUTHORITY;
  executionMode: ExternalExecutionMode;
  jobId: string;
  sourceCommitSha: string;
  workflowRunId: string | null;
  codeVersion: string;
  engineVersion: string;
  datasetIdentity: string;
  datasetSha256: string;
  timeframe: SupportedExternalTimeframe;
  executedAtUtc: string;
  researchParameters: ExternalResearchParameters;
  governanceThresholdsSnapshot: typeof STRICT_GOVERNANCE_THRESHOLDS;
  safetyState: {
    brokerMode: 'DISABLED_NO_LIVE_TRADING';
    offlineBuildMode: true;
    isolatedTempDbOnly: true;
    secretsExposed: false;
  };
  summary: {
    cycleId: string;
    hypothesesGenerated: number;
    experimentsRun: number;
    cacheHits: number;
    preliminaryRejected: number;
    fullValidationsRun: number;
    strictGatesPassed: number;
    rejectionRatePct: number;
    topRejectionReason: string | null;
    totalDurationMs: number;
    peakRssMb: number;
    barsInSample: number;
    barsEmbargo: number;
    barsOutOfSample: number;
    strictlyNonOverlappingSplit: boolean;
  };
  outcomes: ExternalResearchOutcomeSummary[];
  validationStatus: ExternalValidationStatus;
  warnings: string[];
  errors: string[];
  /** Optional targeted registered-strategy metadata (backwards compatible) */
  strategyId?: string;
  strategyVersion?: string;
  stagesRequested?: number[];
  stageResults?: Array<{
    stageNumber: number;
    stageCode: string;
    status: 'PASS' | 'FAIL' | 'BLOCKED' | 'BLOCKED_DATA_UNAVAILABLE';
    metrics?: Record<string, unknown>;
    reason?: string | null;
    evidenceRef?: Record<string, unknown> | null;
  }>;
  backtestEvidence?: {
    totalTrades: number;
    profitFactor: number;
    netProfit: number;
    oosTrades?: number | null;
    oosProfitFactor?: number | null;
    oosNetProfit?: number | null;
    walkForwardPositive?: number | null;
    walkForwardTotal?: number | null;
    dsr?: number | null;
    pbo?: number | null;
    bootstrapCiLow?: number | null;
    bootstrapCiHigh?: number | null;
    mcDd95Pct?: number | null;
    stressNetProfit?: number | null;
  } | null;
}

export interface ExternalResearchResultEnvelope extends ExternalResearchResultPayload {
  resultSha256: string;
}

export interface ExternalEnvIsolationCheck {
  ok: boolean;
  resolvedDbPath: string;
  productionDbPath: string;
  offlineBuildMode: boolean;
  errors: string[];
}

export interface VerifyExternalResearchResultOptions {
  requireMatchingCodeVersion?: boolean;
  requireLocalDatasetVerification?: boolean;
  expectedStrategyId?: string;
  expectedStrategyVersion?: string;
}

export interface ExternalResultVerificationReport {
  valid: boolean;
  authority: typeof EXTERNAL_RESEARCH_AUTHORITY;
  approvalGranted: false;
  hashVerified: boolean;
  computedResultSha256: string | null;
  datasetVerified: boolean | null;
  datasetSha256Match: boolean | null;
  thresholdsVerified: boolean;
  codeVersionMatch: boolean;
  secretScanClean: boolean;
  warnings: string[];
  errors: string[];
}

const FORBIDDEN_SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'POSTGRES_URI_CREDENTIALS', regex: /postgres(?:ql)?:\/\/[^/\s]+:[^@\s]+@/i },
  { label: 'OPENAI_OR_SK_TOKEN', regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { label: 'GITHUB_PAT_TOKEN', regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: 'GOOGLE_API_KEY', regex: /\bAIzaSy[A-Za-z0-9_-]{30,}\b/ },
  { label: 'PRIVATE_KEY_PEM', regex: /-----BEGIN [A-Z ]+PRIVATE KEY-----/ },
  { label: 'SENSITIVE_ENV_ASSIGNMENT', regex: /\b(DATABASE_URL|SESSION_SECRET|EXTERNAL_RESEARCH_IMPORT_SECRET|GEMINI_API_KEY|DERIV_API_TOKEN|B2_APPLICATION_KEY|TWELVE_DATA_API_KEY)\s*=\s*['"]?[^\s'"`]{6,}/i },
  { label: 'PERSONAL_EMAIL_PII', regex: /\b[a-zA-Z0-9._%+-]+@(?:gmail|yahoo|outlook|hotmail|proton)\.[a-z]{2,}\b/i },
];

export function stableCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableCanonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries = keys
    .filter((k) => record[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableCanonicalJson(record[k])}`);
  return `{${entries.join(',')}}`;
}

export function computeExternalResultSha256(payload: ExternalResearchResultPayload): string {
  const canonical = stableCanonicalJson(payload);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function scanSerializedTextForSecretLeaks(serializedText: string): string[] {
  const matches: string[] = [];
  for (const rule of FORBIDDEN_SECRET_PATTERNS) {
    if (rule.regex.test(serializedText)) {
      matches.push(rule.label);
    }
  }
  return matches;
}

export function validateBoundedExternalParameters(params: {
  timeframe: string;
  batchSize: number;
  seed: number;
  mcPaths: number;
  bootstrapIterations: number;
}): {
  timeframe: SupportedExternalTimeframe;
  batchSize: number;
  seed: number;
  mcPaths: number;
  bootstrapIterations: number;
} {
  const tf = params.timeframe.trim().toUpperCase();
  if (!(EXTERNAL_EXECUTION_BOUNDS.allowedTimeframes as readonly string[]).includes(tf)) {
    throw new Error(
      `INVALID_EXTERNAL_TIMEFRAME: "${params.timeframe}". Allowed: ${EXTERNAL_EXECUTION_BOUNDS.allowedTimeframes.join(', ')}`
    );
  }

  const batchSize = Math.trunc(params.batchSize);
  if (!Number.isFinite(batchSize) || batchSize < EXTERNAL_EXECUTION_BOUNDS.minBatchSize || batchSize > EXTERNAL_EXECUTION_BOUNDS.maxBatchSize) {
    throw new Error(
      `INVALID_EXTERNAL_BATCH_SIZE: ${params.batchSize} must be between ${EXTERNAL_EXECUTION_BOUNDS.minBatchSize} and ${EXTERNAL_EXECUTION_BOUNDS.maxBatchSize}`
    );
  }

  const seed = Math.trunc(params.seed);
  if (!Number.isFinite(seed) || seed < EXTERNAL_EXECUTION_BOUNDS.minSeed || seed > EXTERNAL_EXECUTION_BOUNDS.maxSeed) {
    throw new Error(
      `INVALID_EXTERNAL_SEED: ${params.seed} must be between ${EXTERNAL_EXECUTION_BOUNDS.minSeed} and ${EXTERNAL_EXECUTION_BOUNDS.maxSeed}`
    );
  }

  const mcPaths = Math.trunc(params.mcPaths);
  if (!Number.isFinite(mcPaths) || mcPaths < EXTERNAL_EXECUTION_BOUNDS.minMcPaths || mcPaths > EXTERNAL_EXECUTION_BOUNDS.maxMcPaths) {
    throw new Error(
      `INVALID_EXTERNAL_MC_PATHS: ${params.mcPaths} must be between ${EXTERNAL_EXECUTION_BOUNDS.minMcPaths} and ${EXTERNAL_EXECUTION_BOUNDS.maxMcPaths}`
    );
  }

  const bootstrapIterations = Math.trunc(params.bootstrapIterations);
  if (
    !Number.isFinite(bootstrapIterations) ||
    bootstrapIterations < EXTERNAL_EXECUTION_BOUNDS.minBootstrapIterations ||
    bootstrapIterations > EXTERNAL_EXECUTION_BOUNDS.maxBootstrapIterations
  ) {
    throw new Error(
      `INVALID_EXTERNAL_BOOTSTRAP_ITERATIONS: ${params.bootstrapIterations} must be between ${EXTERNAL_EXECUTION_BOUNDS.minBootstrapIterations} and ${EXTERNAL_EXECUTION_BOUNDS.maxBootstrapIterations}`
    );
  }

  return {
    timeframe: tf as SupportedExternalTimeframe,
    batchSize,
    seed,
    mcPaths,
    bootstrapIterations,
  };
}

function isPathInsideDir(targetPath: string, parentDir: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedParent = path.resolve(parentDir);
  return resolvedTarget !== resolvedParent && resolvedTarget.startsWith(resolvedParent + path.sep);
}

export function assertIsolatedExternalExecutionEnv(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd()
): ExternalEnvIsolationCheck {
  const errors: string[] = [];
  const productionDbPath = path.resolve(cwd, 'data', 'supreme_gold.db');
  const explicitDbPath = env.SUPREME_GOLD_DB_PATH?.trim() || '';
  const resolvedDbPath = explicitDbPath ? path.resolve(explicitDbPath) : '';

  if (!explicitDbPath) {
    errors.push('SUPREME_GOLD_DB_PATH_MISSING: External runner must explicitly point to an isolated temp SQLite path.');
  } else {
    if (resolvedDbPath === productionDbPath || isPathInsideDir(resolvedDbPath, path.resolve(cwd, 'data'))) {
      errors.push('PRODUCTION_DB_FORBIDDEN: External runner cannot write inside repository data/ directory.');
    }
    const sysTmp = fs.realpathSync(os.tmpdir());
    let resolvedCandidate = resolvedDbPath;
    try {
      const parentDir = path.dirname(resolvedDbPath);
      if (fs.existsSync(parentDir)) {
        resolvedCandidate = path.join(fs.realpathSync(parentDir), path.basename(resolvedDbPath));
      }
    } catch {
      resolvedCandidate = resolvedDbPath;
    }
    const inTempDir = isPathInsideDir(resolvedDbPath, os.tmpdir()) || isPathInsideDir(resolvedCandidate, sysTmp);
    if (!inTempDir) {
      errors.push(`DB_OUTSIDE_OS_TEMP: "${resolvedDbPath}" must reside inside system temp directory.`);
    }
  }

  const offlineBuildMode = env.OFFLINE_BUILD_MODE === 'true';
  if (!offlineBuildMode) {
    errors.push('OFFLINE_BUILD_MODE_REQUIRED: External runner must execute with OFFLINE_BUILD_MODE=true.');
  }

  if (env.DATABASE_URL && env.DATABASE_URL.trim().length > 0) {
    errors.push('DATABASE_URL_FORBIDDEN: External runner must not receive production PostgreSQL credentials.');
  }

  if (env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim().length > 0) {
    errors.push('GEMINI_API_KEY_FORBIDDEN: External runner must not receive Gemini API keys.');
  }

  return {
    ok: errors.length === 0,
    resolvedDbPath,
    productionDbPath,
    offlineBuildMode,
    errors,
  };
}

export interface CycleSummaryLike {
  cycleId: string;
  codeVersion: string;
  timeframe: DukascopyTimeframe;
  dataSource: string;
  archiveSha256: string;
  barsInSample: number;
  barsEmbargo: number;
  barsOutOfSample: number;
  strictlyNonOverlappingSplit: boolean;
  hypothesesGenerated: number;
  experimentsRun: number;
  cacheHits: number;
  preliminaryRejected: number;
  fullValidationsRun: number;
  strictGatesPassed: number;
  rejectionRatePct: number;
  topRejectionReason: string | null;
  totalDurationMs: number;
  memoryTelemetry?: {
    cpuCount?: number;
    workersUsed?: number;
    effectiveMemoryMb?: number;
    peakRssMb?: number;
  };
  outcomes: Array<Record<string, unknown>>;
  strategyId?: string;
  strategyVersion?: string;
  stagesRequested?: number[];
  stageResults?: ExternalResearchResultPayload['stageResults'];
  backtestEvidence?: ExternalResearchResultPayload['backtestEvidence'];
}

export function buildExternalResearchResultEnvelope(
  cycleSummary: CycleSummaryLike,
  ctx: {
    executionMode: ExternalExecutionMode;
    jobId: string;
    sourceCommitSha: string;
    workflowRunId?: string | null;
    executedAtUtc?: string;
    researchParameters: ExternalResearchParameters;
    warnings?: string[];
    errors?: string[];
  }
): ExternalResearchResultEnvelope {
  const tf = String(cycleSummary.timeframe).toUpperCase();
  if (!(EXTERNAL_EXECUTION_BOUNDS.allowedTimeframes as readonly string[]).includes(tf)) {
    throw new Error(`UNSUPPORTED_EXTERNAL_TIMEFRAME: ${cycleSummary.timeframe}`);
  }

  const sanitizedOutcomes: ExternalResearchOutcomeSummary[] = (cycleSummary.outcomes ?? []).map((raw) => ({
    hypothesisId: String(raw.hypothesisId ?? ''),
    experimentId: raw.experimentId ? String(raw.experimentId) : null,
    strategyCode: String(raw.strategyCode ?? ''),
    family: String(raw.family ?? ''),
    configHash: String(raw.configHash ?? ''),
    status: String(raw.status ?? 'UNKNOWN'),
    isTrades: typeof raw.isTrades === 'number' ? raw.isTrades : null,
    isProfitFactor: typeof raw.isProfitFactor === 'number' ? raw.isProfitFactor : null,
    oosTrades: typeof raw.oosTrades === 'number' ? raw.oosTrades : null,
    oosProfitFactor: typeof raw.oosProfitFactor === 'number' ? raw.oosProfitFactor : null,
    oosNetProfit: typeof raw.oosNetProfit === 'number' ? raw.oosNetProfit : null,
    dsr: typeof raw.dsr === 'number' ? raw.dsr : null,
    dsrMethod: raw.dsrMethod ? String(raw.dsrMethod) : null,
    pbo: typeof raw.pbo === 'number' ? raw.pbo : null,
    pboMethod: raw.pboMethod ? String(raw.pboMethod) : null,
    bhFdrQ: typeof raw.bhFdrQ === 'number' ? raw.bhFdrQ : null,
    bonferroniP: typeof raw.bonferroniP === 'number' ? raw.bonferroniP : null,
    bootstrapCiLow: typeof raw.bootstrapCiLow === 'number' ? raw.bootstrapCiLow : null,
    mcDd95Pct: typeof raw.mcDd95Pct === 'number' ? raw.mcDd95Pct : null,
    walkForward: raw.walkForward ? String(raw.walkForward) : null,
    walkForwardMethod: raw.walkForwardMethod ? String(raw.walkForwardMethod) : null,
    failureReasons: Array.isArray(raw.failureReasons)
      ? raw.failureReasons.map((item) => String(item))
      : raw.rejectionReason
        ? [String(raw.rejectionReason)]
        : [],
  }));

  const warnings = [...(ctx.warnings ?? [])];
  const errors = [...(ctx.errors ?? [])];
  const validationStatus: ExternalValidationStatus =
    errors.length > 0 ? 'ERROR' : cycleSummary.strictlyNonOverlappingSplit ? 'VALID' : 'INVALID';

  const payload: ExternalResearchResultPayload = {
    contractType: EXTERNAL_RESEARCH_CONTRACT_TYPE,
    authority: EXTERNAL_RESEARCH_AUTHORITY,
    executionMode: ctx.executionMode,
    jobId: ctx.jobId,
    sourceCommitSha: ctx.sourceCommitSha,
    workflowRunId: ctx.workflowRunId ?? null,
    codeVersion: cycleSummary.codeVersion || CANONICAL_RESEARCH_CODE_VERSION,
    engineVersion: '2.0.0',
    datasetIdentity: cycleSummary.dataSource || DUKASCOPY_SOURCE_ID,
    datasetSha256: cycleSummary.archiveSha256,
    timeframe: tf as SupportedExternalTimeframe,
    executedAtUtc: ctx.executedAtUtc ?? new Date().toISOString(),
    researchParameters: ctx.researchParameters,
    governanceThresholdsSnapshot: { ...STRICT_GOVERNANCE_THRESHOLDS },
    safetyState: {
      brokerMode: 'DISABLED_NO_LIVE_TRADING',
      offlineBuildMode: true,
      isolatedTempDbOnly: true,
      secretsExposed: false,
    },
    summary: {
      cycleId: cycleSummary.cycleId,
      hypothesesGenerated: cycleSummary.hypothesesGenerated,
      experimentsRun: cycleSummary.experimentsRun,
      cacheHits: cycleSummary.cacheHits,
      preliminaryRejected: cycleSummary.preliminaryRejected,
      fullValidationsRun: cycleSummary.fullValidationsRun,
      strictGatesPassed: cycleSummary.strictGatesPassed,
      rejectionRatePct: cycleSummary.rejectionRatePct,
      topRejectionReason: cycleSummary.topRejectionReason,
      totalDurationMs: cycleSummary.totalDurationMs,
      peakRssMb: Number((cycleSummary.memoryTelemetry?.peakRssMb ?? 0).toFixed(2)),
      barsInSample: cycleSummary.barsInSample,
      barsEmbargo: cycleSummary.barsEmbargo,
      barsOutOfSample: cycleSummary.barsOutOfSample,
      strictlyNonOverlappingSplit: cycleSummary.strictlyNonOverlappingSplit,
    },
    outcomes: sanitizedOutcomes,
    validationStatus,
    warnings,
    errors,
    ...(cycleSummary.strategyId ? { strategyId: cycleSummary.strategyId } : {}),
    ...(cycleSummary.strategyVersion ? { strategyVersion: cycleSummary.strategyVersion } : {}),
    ...(cycleSummary.stagesRequested ? { stagesRequested: cycleSummary.stagesRequested } : {}),
    ...(cycleSummary.stageResults ? { stageResults: cycleSummary.stageResults } : {}),
    ...(cycleSummary.backtestEvidence !== undefined ? { backtestEvidence: cycleSummary.backtestEvidence } : {}),
  };

  const resultSha256 = computeExternalResultSha256(payload);
  return {
    ...payload,
    resultSha256,
  };
}

function thresholdsMatchStrictGovernance(snapshot: unknown): boolean {
  if (!snapshot || typeof snapshot !== 'object') return false;
  const s = snapshot as Record<string, unknown>;
  const expected = STRICT_GOVERNANCE_THRESHOLDS as unknown as Record<string, unknown>;
  const expectedKeys = Object.keys(expected);
  if (expectedKeys.length !== Object.keys(s).length) return false;
  return expectedKeys.every((key) => s[key] === expected[key]);
}

export function verifyExternalResearchResult(
  input: unknown,
  opts: VerifyExternalResearchResultOptions = {}
): ExternalResultVerificationReport {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!input || typeof input !== 'object') {
    return {
      valid: false,
      authority: EXTERNAL_RESEARCH_AUTHORITY,
      approvalGranted: false,
      hashVerified: false,
      computedResultSha256: null,
      datasetVerified: null,
      datasetSha256Match: null,
      thresholdsVerified: false,
      codeVersionMatch: false,
      secretScanClean: false,
      warnings,
      errors: ['ENVELOPE_NOT_AN_OBJECT'],
    };
  }

  const envelope = input as Partial<ExternalResearchResultEnvelope>;

  if (envelope.contractType !== EXTERNAL_RESEARCH_CONTRACT_TYPE) {
    errors.push(`INVALID_CONTRACT_TYPE: ${String(envelope.contractType)}`);
  }
  if (envelope.authority !== EXTERNAL_RESEARCH_AUTHORITY) {
    errors.push(`FORBIDDEN_AUTHORITY_ESCALATION: ${String(envelope.authority)}`);
  }
  if (!envelope.jobId || typeof envelope.jobId !== 'string') {
    errors.push('MISSING_JOB_ID');
  }
  if (!envelope.sourceCommitSha || typeof envelope.sourceCommitSha !== 'string') {
    errors.push('MISSING_SOURCE_COMMIT_SHA');
  }
  if (!envelope.datasetSha256 || !/^[a-f0-9]{64}$/i.test(envelope.datasetSha256)) {
    errors.push('INVALID_OR_MISSING_DATASET_SHA256');
  }
  if (!envelope.timeframe || !(EXTERNAL_EXECUTION_BOUNDS.allowedTimeframes as readonly string[]).includes(envelope.timeframe)) {
    errors.push(`INVALID_TIMEFRAME: ${String(envelope.timeframe)}`);
  }
  if (!envelope.safetyState || envelope.safetyState.brokerMode !== 'DISABLED_NO_LIVE_TRADING') {
    errors.push('BROKER_SAFETY_STATE_VIOLATION');
  }
  if (!envelope.safetyState?.isolatedTempDbOnly || !envelope.safetyState?.offlineBuildMode) {
    errors.push('ISOLATION_SAFETY_STATE_VIOLATION');
  }
  if (!envelope.summary?.strictlyNonOverlappingSplit) {
    errors.push('IS_OOS_SPLIT_NON_OVERLAP_NOT_VERIFIED');
  }

  const thresholdsVerified = thresholdsMatchStrictGovernance(envelope.governanceThresholdsSnapshot);
  if (!thresholdsVerified) {
    errors.push('GOVERNANCE_THRESHOLDS_MODIFIED_OR_WEAKENED');
  }

  const codeVersionMatch = envelope.codeVersion === CANONICAL_RESEARCH_CODE_VERSION;
  if (!codeVersionMatch) {
    if (opts.requireMatchingCodeVersion) {
      errors.push(`CODE_VERSION_MISMATCH: expected=${CANONICAL_RESEARCH_CODE_VERSION} got=${String(envelope.codeVersion)}`);
    } else {
      warnings.push(`CODE_VERSION_DIFFERS: local=${CANONICAL_RESEARCH_CODE_VERSION} external=${String(envelope.codeVersion)}`);
    }
  }

  let computedResultSha256: string | null = null;
  let hashVerified = false;
  if (typeof envelope.resultSha256 === 'string' && /^[a-f0-9]{64}$/i.test(envelope.resultSha256)) {
    const { resultSha256: providedHash, ...rest } = envelope;
    computedResultSha256 = computeExternalResultSha256(rest as ExternalResearchResultPayload);
    hashVerified = computedResultSha256.toLowerCase() === providedHash.toLowerCase();
    if (!hashVerified) {
      errors.push(`RESULT_SHA256_MISMATCH: expected=${computedResultSha256} provided=${providedHash}`);
    }
  } else {
    errors.push('MISSING_OR_MALFORMED_RESULT_SHA256');
  }

  let datasetVerified: boolean | null = null;
  let datasetSha256Match: boolean | null = null;
  if (envelope.timeframe && (EXTERNAL_EXECUTION_BOUNDS.allowedTimeframes as readonly string[]).includes(envelope.timeframe)) {
    const tf = envelope.timeframe as SupportedExternalTimeframe;
    if (isDukascopyArchiveAvailable(tf)) {
      const localSha = getDukascopyFileSha256(tf);
      datasetVerified = true;
      datasetSha256Match = localSha.toLowerCase() === String(envelope.datasetSha256 ?? '').toLowerCase();
      if (!datasetSha256Match) {
        errors.push(`DATASET_SHA256_MISMATCH: local=${localSha} external=${String(envelope.datasetSha256)}`);
      }
    } else {
      datasetVerified = false;
      datasetSha256Match = null;
      if (opts.requireLocalDatasetVerification) {
        errors.push(`LOCAL_DATASET_UNAVAILABLE_FOR_VERIFICATION: ${tf}`);
      } else {
        warnings.push(`LOCAL_DATASET_UNAVAILABLE_FOR_VERIFICATION: ${tf}`);
      }
    }
  }

  const secretFindings = scanSerializedTextForSecretLeaks(JSON.stringify(envelope));
  const secretScanClean = secretFindings.length === 0;
  if (!secretScanClean) {
    errors.push(`SECRET_OR_PII_LEAK_DETECTED: ${secretFindings.join(', ')}`);
  }

  if (opts.expectedStrategyId && envelope.strategyId && envelope.strategyId !== opts.expectedStrategyId) {
    errors.push(`STRATEGY_ID_MISMATCH: expected=${opts.expectedStrategyId} external=${envelope.strategyId}`);
  } else if (opts.expectedStrategyId && !envelope.strategyId) {
    warnings.push(`EXTERNAL_ENVELOPE_MISSING_STRATEGY_ID: expected=${opts.expectedStrategyId}`);
  }
  if (opts.expectedStrategyVersion && envelope.strategyVersion && envelope.strategyVersion !== opts.expectedStrategyVersion) {
    errors.push(`STRATEGY_VERSION_MISMATCH: expected=${opts.expectedStrategyVersion} external=${envelope.strategyVersion}`);
  }

  return {
    valid: errors.length === 0 && envelope.validationStatus === 'VALID',
    authority: EXTERNAL_RESEARCH_AUTHORITY,
    approvalGranted: false,
    hashVerified,
    computedResultSha256,
    datasetVerified,
    datasetSha256Match,
    thresholdsVerified,
    codeVersionMatch,
    secretScanClean,
    warnings,
    errors,
  };
}

export interface TargetedExternalDispatchManifest {
  manifestType: 'SUPREME_EXTERNAL_COMPUTE_DISPATCH_V1';
  workflowFile: '.github/workflows/external-research-compute.yml';
  authority: typeof EXTERNAL_RESEARCH_AUTHORITY;
  strategyId: string;
  strategyVersion: string;
  strategyCode: string;
  timeframe: SupportedExternalTimeframe;
  datasetIdentity: string;
  datasetSha256: string | null;
  stagesRequested: number[];
  researchParameters: ExternalResearchParameters;
  cliCommand: string;
  createdAtUtc: string;
  dispatchedRemoteVerified: false;
  note: string;
}

export function buildTargetedExternalDispatchManifest(input: {
  strategyId: string;
  strategyVersion: string;
  strategyCode: string;
  timeframe: string;
  stagesRequested?: number[];
  mcPaths?: number;
  bootstrapIterations?: number;
  seed?: number;
}): TargetedExternalDispatchManifest {
  const tf = input.timeframe.trim().toUpperCase();
  const validated = validateBoundedExternalParameters({
    timeframe: (EXTERNAL_EXECUTION_BOUNDS.allowedTimeframes as readonly string[]).includes(tf) ? tf : 'M15',
    batchSize: 1,
    seed: input.seed ?? 42,
    mcPaths: input.mcPaths ?? 1000,
    bootstrapIterations: input.bootstrapIterations ?? 1000,
  });
  const stages = input.stagesRequested?.length ? input.stagesRequested : [4, 6, 7, 8, 10];
  const datasetSha256 = isDukascopyArchiveAvailable(validated.timeframe)
    ? getDukascopyFileSha256(validated.timeframe)
    : null;
  const stagesCsv = stages.join(',');
  return {
    manifestType: 'SUPREME_EXTERNAL_COMPUTE_DISPATCH_V1',
    workflowFile: '.github/workflows/external-research-compute.yml',
    authority: EXTERNAL_RESEARCH_AUTHORITY,
    strategyId: input.strategyId,
    strategyVersion: input.strategyVersion,
    strategyCode: input.strategyCode,
    timeframe: validated.timeframe,
    datasetIdentity: DUKASCOPY_SOURCE_ID,
    datasetSha256,
    stagesRequested: stages,
    researchParameters: {
      batchSize: 1,
      seed: validated.seed,
      mcPaths: validated.mcPaths,
      bootstrapIterations: validated.bootstrapIterations,
      fastScreenBeforeFullValidation: false,
      useCache: false,
    },
    cliCommand: `npx tsx scripts/run-external-research.ts --strategy-id ${input.strategyId} --strategy-version ${input.strategyVersion} --timeframe ${validated.timeframe} --stages ${stagesCsv} --mc-paths ${validated.mcPaths} --bootstrap ${validated.bootstrapIterations} --seed ${validated.seed} --out /tmp/external_research_${input.strategyId}.json`,
    createdAtUtc: new Date().toISOString(),
    dispatchedRemoteVerified: false,
    note: 'Manifest prepared by Render coordinator without running heavy MC/Bootstrap locally. Dispatch on GitHub Actions, then ingest the resulting SHA-256 sealed envelope via POST /api/mgr2/strategies/:id/external-compute/ingest.',
  };
}

export const EXTERNAL_IMPORT_MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
export const EXTERNAL_IMPORT_MIN_SECRET_LENGTH = 32;

export function signExternalResearchImportPayload(params: {
  rawBody: string;
  timestamp: string;
  nonce: string;
  secret: string;
}): string {
  const { rawBody, timestamp, nonce, secret } = params;
  if (!secret || secret.trim().length < EXTERNAL_IMPORT_MIN_SECRET_LENGTH) {
    throw new Error(`EXTERNAL_RESEARCH_IMPORT_SECRET must be at least ${EXTERNAL_IMPORT_MIN_SECRET_LENGTH} characters.`);
  }
  const digest = crypto
    .createHmac('sha256', secret.trim())
    .update(`${timestamp}.${nonce}.${rawBody}`, 'utf8')
    .digest('hex');
  return `sha256=${digest}`;
}

export function verifyExternalResearchImportSignature(params: {
  rawBody: string;
  timestamp: string | undefined;
  nonce: string | undefined;
  signature: string | undefined;
  secret: string | undefined;
  nowMs?: number;
  maxSkewMs?: number;
}): { ok: boolean; error?: string } {
  const secret = params.secret?.trim() ?? '';
  if (secret.length < EXTERNAL_IMPORT_MIN_SECRET_LENGTH) {
    return { ok: false, error: 'IMPORT_SECRET_NOT_CONFIGURED' };
  }
  const timestamp = String(params.timestamp ?? '').trim();
  const nonce = String(params.nonce ?? '').trim();
  const signature = String(params.signature ?? '').trim();
  if (!timestamp || !nonce || !signature) {
    return { ok: false, error: 'MISSING_SIGNATURE_HEADERS' };
  }
  if (nonce.length < 8 || nonce.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(nonce)) {
    return { ok: false, error: 'INVALID_NONCE' };
  }
  const tsMs = /^\d+$/.test(timestamp) ? Number(timestamp) : Date.parse(timestamp);
  const nowMs = params.nowMs ?? Date.now();
  const maxSkewMs = params.maxSkewMs ?? EXTERNAL_IMPORT_MAX_CLOCK_SKEW_MS;
  if (!Number.isFinite(tsMs) || Math.abs(nowMs - tsMs) > maxSkewMs) {
    return { ok: false, error: 'TIMESTAMP_OUT_OF_WINDOW' };
  }
  if (!/^sha256=[a-f0-9]{64}$/i.test(signature)) {
    return { ok: false, error: 'MALFORMED_SIGNATURE' };
  }
  const expected = signExternalResearchImportPayload({
    rawBody: params.rawBody,
    timestamp,
    nonce,
    secret,
  });
  const sigBuf = Buffer.from(signature.toLowerCase(), 'utf8');
  const expBuf = Buffer.from(expected.toLowerCase(), 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, error: 'SIGNATURE_MISMATCH' };
  }
  return { ok: true };
}

