import fs from 'node:fs';
import os from 'node:os';

export interface RuntimeComputeProfile {
  cpuCount: number;
  effectiveMemoryMb: number;
  heapLimitMb: number | null;
  isMemoryConstrained512: boolean;
  isGitHubActions: boolean;
  isRender: boolean;
  maxResearchRssMb: number;
  recommendedResearchWorkerThreads: number;
  recommendedDukascopyCacheTimeframes: number;
  recommendedDukascopyCacheBytes: number;
  recommendedCsvCacheArchives: number;
  recommendedCsvCacheBytes: number;
  recommendedSqliteCacheKb: number;
  recommendedSqliteMmapBytes: number;
  recommendedPgPoolMax: number;
}

function readNodeOptionsHeapLimitMb(): number | null {
  const raw = process.env.NODE_OPTIONS || '';
  const match = raw.match(/--max-old-space-size=(\d+)/);
  if (!match) return null;
  const parsed = Number(match[1]);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function readPositiveIntFromFile(filePath: string): number | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw || raw === 'max') return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Detects the genuine OS or Linux cgroup memory ceiling rather than hardcoding
 * conservative limits globally. Automatically adapts between Render Free (512 MB),
 * standard cloud VMs, and GitHub Actions ubuntu-latest (16 GB / 4 vCPU).
 */
export function getEffectiveMemoryLimitMb(): number {
  const hostMemMb = Math.max(128, Math.round(os.totalmem() / (1024 * 1024)));

  // Cgroup v2 memory ceiling, then cgroup v1 fallback
  const cgroupBytes =
    readPositiveIntFromFile('/sys/fs/cgroup/memory.max') ??
    readPositiveIntFromFile('/sys/fs/cgroup/memory/memory.limit_in_bytes');

  let effective = hostMemMb;
  if (cgroupBytes !== null) {
    const cgroupMb = Math.round(cgroupBytes / (1024 * 1024));
    // Ignore bogus near-infinite cgroup defaults (>= host RAM)
    if (cgroupMb >= 128 && cgroupMb < hostMemMb) {
      effective = cgroupMb;
    }
  }

  return effective;
}

export function getRuntimeComputeProfile(): RuntimeComputeProfile {
  const cpuCount = Math.max(1, os.cpus().length || 1);
  const effectiveMemoryMb = getEffectiveMemoryLimitMb();
  const heapLimitMb = readNodeOptionsHeapLimitMb();
  const isGitHubActions = process.env.GITHUB_ACTIONS === 'true';
  const isRender = process.env.RENDER === 'true';
  const isHeapConstrained512 = heapLimitMb !== null && heapLimitMb <= 512;
  const isMemoryConstrained512 = effectiveMemoryMb <= 768 || isHeapConstrained512;

  const envMaxRss = Number(process.env.MAX_RESEARCH_RSS_MB);
  const maxResearchRssMb =
    Number.isFinite(envMaxRss) && envMaxRss > 0
      ? envMaxRss
      : isMemoryConstrained512
        ? Math.min(380, Math.max(256, Math.floor((heapLimitMb ?? effectiveMemoryMb) * 0.9)))
        : Math.floor(effectiveMemoryMb * 0.9);

  const envWorkers = Number(process.env.RESEARCH_WORKER_THREADS);
  const recommendedResearchWorkerThreads =
    Number.isFinite(envWorkers) && envWorkers >= 1
      ? Math.floor(envWorkers)
      : isMemoryConstrained512
        ? 1
        : cpuCount;

  const envDukaTfs = Number(process.env.MAX_CACHED_TIMEFRAMES);
  const recommendedDukascopyCacheTimeframes =
    Number.isFinite(envDukaTfs) && envDukaTfs >= 0
      ? Math.floor(envDukaTfs)
      : isMemoryConstrained512
        ? 0
        : effectiveMemoryMb >= 2048
          ? 6
          : effectiveMemoryMb >= 1024
            ? 3
            : 1;

  const envDukaCacheMb = Number(process.env.MAX_ARCHIVE_CACHE_MB);
  const recommendedDukascopyCacheBytes =
    Number.isFinite(envDukaCacheMb) && envDukaCacheMb >= 0
      ? Math.floor(envDukaCacheMb * 1024 * 1024)
      : isMemoryConstrained512
        ? 0
        : (effectiveMemoryMb >= 2048
            ? Math.min(2048, Math.floor(effectiveMemoryMb * 0.35))
            : effectiveMemoryMb >= 1024
              ? 256
              : 96) *
          1024 *
          1024;

  const envCsvArchives = Number(process.env.MAX_CACHED_CSV_ARCHIVES);
  const recommendedCsvCacheArchives =
    Number.isFinite(envCsvArchives) && envCsvArchives >= 1
      ? Math.floor(envCsvArchives)
      : effectiveMemoryMb >= 2048
        ? 6
        : 2;

  const envCsvBytes = Number(process.env.MAX_CSV_ARCHIVE_CACHE_BYTES);
  const recommendedCsvCacheBytes =
    Number.isFinite(envCsvBytes) && envCsvBytes >= 8 * 1024 * 1024
      ? Math.floor(envCsvBytes)
      : (effectiveMemoryMb >= 2048 ? 256 : 48) * 1024 * 1024;

  const envSqliteKb = Number(process.env.SQLITE_CACHE_KB);
  const recommendedSqliteCacheKb =
    Number.isFinite(envSqliteKb) && envSqliteKb >= 1024
      ? Math.floor(envSqliteKb)
      : effectiveMemoryMb >= 2048
        ? 65_536
        : isMemoryConstrained512
          ? 12_288
          : 32_768;

  const envSqliteMmap = Number(process.env.SQLITE_MMAP_BYTES);
  const recommendedSqliteMmapBytes =
    Number.isFinite(envSqliteMmap) && envSqliteMmap >= 0
      ? Math.floor(envSqliteMmap)
      : effectiveMemoryMb >= 2048
        ? 268_435_456
        : 0;

  const envPgPool = Number(process.env.PG_POOL_MAX);
  const recommendedPgPoolMax =
    Number.isFinite(envPgPool) && envPgPool >= 1
      ? Math.min(32, Math.floor(envPgPool))
      : isMemoryConstrained512
        ? 5
        : Math.min(20, Math.max(6, cpuCount * 3));

  return {
    cpuCount,
    effectiveMemoryMb,
    heapLimitMb,
    isMemoryConstrained512,
    isGitHubActions,
    isRender,
    maxResearchRssMb,
    recommendedResearchWorkerThreads,
    recommendedDukascopyCacheTimeframes,
    recommendedDukascopyCacheBytes,
    recommendedCsvCacheArchives,
    recommendedCsvCacheBytes,
    recommendedSqliteCacheKb,
    recommendedSqliteMmapBytes,
    recommendedPgPoolMax,
  };
}
