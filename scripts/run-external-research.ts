import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertIsolatedExternalExecutionEnv,
  buildExternalResearchResultEnvelope,
  scanSerializedTextForSecretLeaks,
  validateBoundedExternalParameters,
  verifyExternalResearchResult,
  type ExternalExecutionMode,
} from '../server/engines/externalResearchComputeContract.ts';

interface CliArgs {
  timeframe: string;
  batchSize: number;
  seed: number;
  mcPaths: number;
  bootstrapIterations: number;
  fastScreenBeforeFullValidation: boolean;
  outPath: string;
  verifyOnlyPath: string | null;
  jobId: string;
  sourceCommitSha: string;
  workflowRunId: string | null;
  workerThreads: number | null;
}

function parseCliArgs(argv: string[]): CliArgs {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      map.set(token.slice(2, eqIdx), token.slice(eqIdx + 1));
    } else {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        map.set(token.slice(2), next);
        i++;
      } else {
        map.set(token.slice(2), 'true');
      }
    }
  }

  const defaultJobId =
    process.env.GITHUB_RUN_ID
      ? `GHA-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT ?? '1'}`
      : `EXT-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  const workersRaw = map.get('workers') ?? process.env.RESEARCH_WORKER_THREADS;
  const workerThreads = workersRaw && Number.isFinite(Number(workersRaw)) ? Math.max(1, Math.floor(Number(workersRaw))) : null;

  return {
    timeframe: map.get('timeframe') ?? process.env.EXT_RESEARCH_TIMEFRAME ?? 'H1',
    batchSize: Number(map.get('batch-size') ?? process.env.EXT_RESEARCH_BATCH_SIZE ?? 9),
    seed: Number(map.get('seed') ?? process.env.EXT_RESEARCH_SEED ?? 42),
    mcPaths: Number(map.get('mc-paths') ?? process.env.EXT_RESEARCH_MC_PATHS ?? 1000),
    bootstrapIterations: Number(map.get('bootstrap') ?? process.env.EXT_RESEARCH_BOOTSTRAP ?? 1000),
    fastScreenBeforeFullValidation: (map.get('fast-screen') ?? 'true').toLowerCase() !== 'false',
    outPath: path.resolve(map.get('out') ?? path.join(os.tmpdir(), 'external_research_result.json')),
    verifyOnlyPath: map.get('verify-only') ? path.resolve(map.get('verify-only')!) : null,
    jobId: map.get('job-id') ?? defaultJobId,
    sourceCommitSha: map.get('source-commit') ?? process.env.GITHUB_SHA ?? 'LOCAL_UNCOMMITTED_SNAPSHOT',
    workflowRunId: map.get('workflow-run-id') ?? process.env.GITHUB_RUN_ID ?? null,
    workerThreads,
  };
}

function cleanupTempSqliteFiles(dbFile: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const candidate = `${dbFile}${suffix}`;
    try {
      if (fs.existsSync(candidate)) {
        fs.unlinkSync(candidate);
      }
    } catch {
      // Best-effort temp cleanup
    }
  }
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.verifyOnlyPath) {
    if (!fs.existsSync(args.verifyOnlyPath)) {
      console.error(JSON.stringify({ ok: false, error: `VERIFY_TARGET_NOT_FOUND: ${args.verifyOnlyPath}` }));
      process.exit(1);
    }
    const raw = fs.readFileSync(args.verifyOnlyPath, 'utf8');
    const parsed = JSON.parse(raw);
    const verification = verifyExternalResearchResult(parsed, {
      requireMatchingCodeVersion: true,
      requireLocalDatasetVerification: true,
    });
    console.log(JSON.stringify({ ok: verification.valid, verification }, null, 2));
    if (!verification.valid) {
      process.exit(1);
    }
    return;
  }

  const validated = validateBoundedExternalParameters({
    timeframe: args.timeframe,
    batchSize: args.batchSize,
    seed: args.seed,
    mcPaths: args.mcPaths,
    bootstrapIterations: args.bootstrapIterations,
  });

  const tempDbPath = path.join(
    os.tmpdir(),
    `supreme_ext_research_${process.pid}_${crypto.randomBytes(4).toString('hex')}.db`
  );

  // Enforce strict sandbox isolation before importing server/db or orchestrator
  process.env.OFFLINE_BUILD_MODE = 'true';
  process.env.DISABLE_HMR = 'true';
  process.env.SUPREME_GOLD_DB_PATH = tempDbPath;
  process.env.SQLITE_JOURNAL_MODE = 'DELETE';
  // Never pass live credentials or PostgreSQL URLs into isolated research runs
  delete process.env.DATABASE_URL;
  delete process.env.GEMINI_API_KEY;
  delete process.env.DERIV_API_TOKEN;
  delete process.env.TWELVE_DATA_API_KEY;

  const isolationCheck = assertIsolatedExternalExecutionEnv(process.env, process.cwd());
  if (!isolationCheck.ok) {
    console.error(JSON.stringify({ ok: false, isolationCheck }, null, 2));
    process.exit(1);
  }

  const executionMode: ExternalExecutionMode =
    process.env.GITHUB_ACTIONS === 'true' ? 'GITHUB_ACTIONS_ISOLATED_RUNNER' : 'LOCAL_ISOLATED_SANDBOX';

  try {
    const { clearAllHistoricalCaches, runBoundedResearchCycle } = await import(
      '../server/engines/strategicResearchOrchestrator.ts'
    );

    const cycleSummary = await runBoundedResearchCycle({
      timeframe: validated.timeframe,
      batchSize: validated.batchSize,
      seed: validated.seed,
      mcPaths: validated.mcPaths,
      bootstrapIterations: validated.bootstrapIterations,
      fastScreenBeforeFullValidation: args.fastScreenBeforeFullValidation,
      useCache: false,
      triggerSource: executionMode,
      workerThreads: args.workerThreads ?? undefined,
    });

    clearAllHistoricalCaches();

    const envelope = buildExternalResearchResultEnvelope(cycleSummary, {
      executionMode,
      jobId: args.jobId,
      sourceCommitSha: args.sourceCommitSha,
      workflowRunId: args.workflowRunId,
      researchParameters: {
        batchSize: validated.batchSize,
        seed: validated.seed,
        mcPaths: validated.mcPaths,
        bootstrapIterations: validated.bootstrapIterations,
        fastScreenBeforeFullValidation: args.fastScreenBeforeFullValidation,
        useCache: false,
      },
    });

    const serialized = JSON.stringify(envelope, null, 2);
    const leaks = scanSerializedTextForSecretLeaks(serialized);
    if (leaks.length > 0) {
      console.error(JSON.stringify({ ok: false, error: 'SECRET_SCAN_FAILED', leaks }));
      process.exit(1);
    }

    const verification = verifyExternalResearchResult(envelope, {
      requireMatchingCodeVersion: true,
      requireLocalDatasetVerification: true,
    });

    fs.mkdirSync(path.dirname(args.outPath), { recursive: true });
    fs.writeFileSync(args.outPath, `${serialized}\n`, 'utf8');

    console.log(
      JSON.stringify(
        {
          ok: verification.valid,
          outPath: args.outPath,
          jobId: envelope.jobId,
          timeframe: envelope.timeframe,
          experimentsRun: envelope.summary.experimentsRun,
          strictGatesPassed: envelope.summary.strictGatesPassed,
          totalDurationMs: envelope.summary.totalDurationMs,
          peakRssMb: envelope.summary.peakRssMb,
          cpuCount: cycleSummary.memoryTelemetry?.cpuCount ?? null,
          workersUsed: cycleSummary.memoryTelemetry?.workersUsed ?? 1,
          resultSha256: envelope.resultSha256,
          verification,
        },
        null,
        2
      )
    );

    if (!verification.valid) {
      process.exit(1);
    }
  } finally {
    cleanupTempSqliteFiles(tempDbPath);
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  process.exit(1);
});
