import fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import {
  buildChronologicalBlockReturns,
  executeCanonicalResearchOn6YrArchive,
  type CanonicalResearchContract,
} from './canonicalResearchContract.ts';
import {
  getDukascopyStrictIsOosSplit,
  loadCompactHigherTfCloses,
  type DukascopyTimeframe,
} from './dukascopyArchiveAdapter.ts';

export interface WorkerResearchTask {
  index: number;
  hypId: string;
  expId: string;
  contract: CanonicalResearchContract;
  fastScreenBeforeFullValidation: boolean;
  totalFamilyTrials: number;
  mcPaths: number;
  bootstrapIterations: number;
}

export interface WorkerInputPayload {
  timeframe: DukascopyTimeframe;
  tasks: WorkerResearchTask[];
  isolatedWorkerDbPath?: string;
}

export interface WorkerResearchOutputItem {
  index: number;
  hypId: string;
  expId: string;
  configHash: string;
  effectiveParameters: Record<string, number>;
  defaultsUsed: string[];
  codeVersion: string;
  dataProvenance: {
    dataSource: string;
    sha256: string;
    inSampleWindowUtc: string;
    embargoWindowUtc: string;
    outOfSampleWindowUtc: string;
    mtfCausalVerified: boolean;
  };
  isMetrics: ReturnType<typeof executeCanonicalResearchOn6YrArchive>['validation']['isMetrics'];
  oosMetrics: ReturnType<typeof executeCanonicalResearchOn6YrArchive>['validation']['oosMetrics'];
  walkForward: ReturnType<typeof executeCanonicalResearchOn6YrArchive>['validation']['walkForward'];
  bootstrap95Ci: ReturnType<typeof executeCanonicalResearchOn6YrArchive>['validation']['bootstrap95Ci'];
  dsr: ReturnType<typeof executeCanonicalResearchOn6YrArchive>['validation']['dsr'];
  pbo: ReturnType<typeof executeCanonicalResearchOn6YrArchive>['validation']['pbo'];
  bhFdr: ReturnType<typeof executeCanonicalResearchOn6YrArchive>['validation']['bhFdr'];
  monteCarlo: ReturnType<typeof executeCanonicalResearchOn6YrArchive>['validation']['monteCarlo'];
  newsContextDisclosure: ReturnType<typeof executeCanonicalResearchOn6YrArchive>['validation']['newsContextDisclosure'];
  failureReasons: string[];
  isStage1Rejected: boolean;
  screenMs: number;
  fullValMs: number;
  oosPnls: number[];
  blockReturns8: number[];
}

export interface WorkerResultMessage {
  items: WorkerResearchOutputItem[];
  peakRssMb: number;
}

function cleanupWorkerTempDb(dbFile?: string): void {
  if (!dbFile) return;
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    try {
      const target = `${dbFile}${suffix}`;
      if (fs.existsSync(target)) fs.unlinkSync(target);
    } catch {
      // Ignore cleanup errors
    }
  }
}

function runWorker(): void {
  const input = workerData as WorkerInputPayload;
  try {
    if (!input || !Array.isArray(input.tasks)) {
      throw new Error('INVALID_WORKER_INPUT_PAYLOAD');
    }

    const split = getDukascopyStrictIsOosSplit(input.timeframe);
    const preloadedCompactMtf =
      input.timeframe === 'M15'
        ? {
            h1: loadCompactHigherTfCloses('H1'),
            h4: loadCompactHigherTfCloses('H4'),
          }
        : undefined;

    const oosWindowStartMs = split.outOfSampleBars[0]?.ts ?? 0;
    const oosWindowEndMs = split.outOfSampleBars[split.outOfSampleBars.length - 1]?.closeTs ?? 1;
    let peakRssMb = process.memoryUsage().rss / (1024 * 1024);

    const items: WorkerResearchOutputItem[] = [];

    for (const task of input.tasks) {
      const tRunStart = Date.now();
      let screenMs = 0;
      let fullValMs = 0;
      let result;

      if (task.fastScreenBeforeFullValidation) {
        const prelim = executeCanonicalResearchOn6YrArchive(task.contract, {
          totalFamilyTrials: task.totalFamilyTrials,
          fastPreliminaryOnly: true,
          preloadedCompactMtf,
          preloadedSplit: split,
        });
        screenMs = Date.now() - tRunStart;
        if (prelim.validation.failureReasons.some((r) => r.startsWith('STAGE1_EARLY_REJECT'))) {
          result = prelim;
        } else {
          const tFull = Date.now();
          result = executeCanonicalResearchOn6YrArchive(task.contract, {
            totalFamilyTrials: task.totalFamilyTrials,
            fastPreliminaryOnly: false,
            mcPaths: task.mcPaths,
            bootstrapIterations: task.bootstrapIterations,
            preloadedCompactMtf,
            preloadedSplit: split,
          });
          fullValMs = Date.now() - tFull;
        }
      } else {
        result = executeCanonicalResearchOn6YrArchive(task.contract, {
          totalFamilyTrials: task.totalFamilyTrials,
          fastPreliminaryOnly: false,
          mcPaths: task.mcPaths,
          bootstrapIterations: task.bootstrapIterations,
          preloadedCompactMtf,
          preloadedSplit: split,
        });
        fullValMs = Date.now() - tRunStart;
      }

      const isStage1Rejected = result.validation.failureReasons.some((r) => r.startsWith('STAGE1_EARLY_REJECT'));
      const oosPnls = result.tradesOos.map((t) => t.netPnlUsd);
      const blockReturns8 = isStage1Rejected
        ? new Array<number>(8).fill(0)
        : buildChronologicalBlockReturns(result.tradesOos, oosWindowStartMs, oosWindowEndMs, 8);

      items.push({
        index: task.index,
        hypId: task.hypId,
        expId: task.expId,
        configHash: result.contractHash,
        effectiveParameters: result.effectiveParameters,
        defaultsUsed: result.defaultsUsed,
        codeVersion: result.codeVersion,
        dataProvenance: {
          dataSource: result.dataProvenance.dataSource,
          sha256: result.dataProvenance.sha256,
          inSampleWindowUtc: result.dataProvenance.inSampleWindowUtc,
          embargoWindowUtc: result.dataProvenance.embargoWindowUtc,
          outOfSampleWindowUtc: result.dataProvenance.outOfSampleWindowUtc,
          mtfCausalVerified: result.dataProvenance.mtfCausalVerified,
        },
        isMetrics: result.validation.isMetrics,
        oosMetrics: result.validation.oosMetrics,
        walkForward: result.validation.walkForward,
        bootstrap95Ci: result.validation.bootstrap95Ci,
        dsr: result.validation.dsr,
        pbo: result.validation.pbo,
        bhFdr: result.validation.bhFdr,
        monteCarlo: result.validation.monteCarlo,
        newsContextDisclosure: result.validation.newsContextDisclosure,
        failureReasons: [...result.validation.failureReasons],
        isStage1Rejected,
        screenMs,
        fullValMs,
        oosPnls,
        blockReturns8,
      });

      peakRssMb = Math.max(peakRssMb, process.memoryUsage().rss / (1024 * 1024));
    }

    parentPort?.postMessage({
      items,
      peakRssMb: Number(peakRssMb.toFixed(2)),
    } satisfies WorkerResultMessage);
  } finally {
    cleanupWorkerTempDb(input?.isolatedWorkerDbPath);
  }
}

runWorker();
