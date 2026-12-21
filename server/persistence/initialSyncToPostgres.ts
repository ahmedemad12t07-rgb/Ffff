import 'dotenv/config';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  flushMindLearningMirrorQueue,
  processMindSyncOutbox,
} from './mindLearningPostgres.ts';
import { runPostgresInternalSelfTest } from './postgresSelfTest.ts';
import {
  EXTENDED_SNAPSHOT_KEY,
  getPostgresPool,
  isPostgresConfigured,
  pushInstitutionSnapshotToPostgres,
} from './postgresStore.ts';

function printUsageAndExit(message: string, code = 1): never {
  console.error(`[InitialSync] ${message}`);
  console.error(
    'Usage:\n' +
      '  Dry-run (default, read-only): DATABASE_URL=... PGSSLMODE=require npx tsx server/persistence/initialSyncToPostgres.ts\n' +
      '  Execute real sync:            DATABASE_URL=... PGSSLMODE=require npx tsx server/persistence/initialSyncToPostgres.ts --execute --confirm-backup'
  );
  process.exit(code);
}

const KNOWN_OUTBOX_EVENT_TYPES = new Set<string>([
  'MIND_WEIGHT_VERSION_SAVED',
  'MIND_WEIGHT_STATUS_UPDATED',
  'MIND_WEIGHT_PROMOTED',
  'MIND_WEIGHT_ROLLED_BACK',
  'MIND_STRESS_SIM_SAVED',
  'MIND_REWARD_EVAL_SAVED',
  'MIND_SHADOW_CMP_SAVED',
  'MIND_SHADOW_CMP_COUNTERFACTUAL_UPDATED',
  'MIND_MEMORY_SAVED',
  'MIND_VALIDATION_RUN_SAVED',
  'MIND_CHALLENGER_REVIEW_SAVED',
  'MIND_DRIFT_EVENT_SAVED',
  'MIND_PENDING_DELTA_SAVED',
  'MIND_PENDING_DELTA_BATCH_UPDATED',
]);

async function main() {
  const args = new Set(process.argv.slice(2));
  const execute = args.has('--execute');
  const confirmBackup = args.has('--confirm-backup');

  if (!isPostgresConfigured()) {
    printUsageAndExit(
      'DATABASE_URL is not configured or points to a Render internal-only hostname outside Render. Supply a reachable PostgreSQL DATABASE_URL first.'
    );
  }

  if (execute && !confirmBackup) {
    printUsageAndExit(
      'Refusing to run --execute without --confirm-backup. Take a PostgreSQL backup and run 03_shadow_candidate_freeze_and_pending_queue.sql first.'
    );
  }

  const dbPath =
    process.env.SUPREME_GOLD_DB_PATH?.trim() || path.resolve(process.cwd(), 'data', 'supreme_gold.db');
  const sqlite = new Database(dbPath, { readonly: !execute });

  try {
    const integrity = String(sqlite.pragma('integrity_check', { simple: true }) ?? 'unknown');
    if (integrity !== 'ok') {
      throw new Error(`Local SQLite integrity_check failed: ${integrity}`);
    }

    const beforeOutbox = sqlite
      .prepare(`SELECT status, COUNT(*) AS c FROM pg_mind_sync_outbox GROUP BY status ORDER BY status`)
      .all() as Array<{ status: string; c: number }>;

    const outboxEventTypes = sqlite
      .prepare(`SELECT event_type, COUNT(*) AS c FROM pg_mind_sync_outbox WHERE status = 'PENDING' GROUP BY event_type ORDER BY c DESC`)
      .all() as Array<{ event_type: string; c: number }>;

    const unknownEventTypes = outboxEventTypes
      .map((r) => r.event_type)
      .filter((t) => !KNOWN_OUTBOX_EVENT_TYPES.has(t));

    if (unknownEventTypes.length > 0) {
      throw new Error(`Unknown pending outbox event types found: ${unknownEventTypes.join(', ')}`);
    }

    const pool = await getPostgresPool();
    if (!pool) {
      throw new Error('Could not establish PostgreSQL connection pool.');
    }

    // Check Migration 03 prerequisite BEFORE writing anything
    const migCheck = await pool.query(
      `SELECT
         EXISTS (
           SELECT 1 FROM information_schema.tables
           WHERE table_schema = current_schema() AND table_name = 'pg_mind_pending_deltas'
         ) AS has_pending_deltas,
         EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = current_schema() AND table_name = 'pg_mind_weight_versions' AND column_name = 'is_frozen'
         ) AS has_is_frozen,
         EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = current_schema() AND table_name = 'pg_mind_weight_versions' AND column_name = 'frozen_at'
         ) AS has_frozen_at`
    );
    const migRow = migCheck.rows[0] as {
      has_pending_deltas?: boolean;
      has_is_frozen?: boolean;
      has_frozen_at?: boolean;
    };
    const hasMigration03 = Boolean(
      migRow?.has_pending_deltas && migRow?.has_is_frozen && migRow?.has_frozen_at
    );

    console.log(
      JSON.stringify(
        {
          mode: execute ? 'EXECUTE' : 'DRY_RUN_READONLY',
          sqlitePath: dbPath,
          sqliteIntegrity: integrity,
          hasMigration03,
          migration03Checks: migRow,
          localOutboxBefore: beforeOutbox,
          pendingEventTypes: outboxEventTypes,
        },
        null,
        2
      )
    );

    if (!hasMigration03) {
      throw new Error(
        'Migration 03 is incomplete in PostgreSQL (requires pg_mind_pending_deltas, is_frozen, and frozen_at). Run server/persistence/migrations/03_shadow_candidate_freeze_and_pending_queue.sql first.'
      );
    }

    if (!execute) {
      const preReport = await runPostgresInternalSelfTest(sqlite, pool);
      console.log(JSON.stringify({ dryRunSelfTest: preReport }, null, 2));
      return;
    }

    // 1. Drain persisted SQLite pg_mind_sync_outbox chronologically & idempotently (zero drops/duplicates)
    const batchSize = 50;
    const maxBatches = 100;
    let totalOutboxProcessed = 0;
    let totalOutboxFailed = 0;
    let outboxBatches = 0;

    while (outboxBatches < maxBatches) {
      const pendingBefore = Number(
        (sqlite.prepare(`SELECT COUNT(*) AS c FROM pg_mind_sync_outbox WHERE status = 'PENDING'`).get() as { c: number }).c
      );
      if (pendingBefore === 0) break;

      const batchRes = await processMindSyncOutbox(pool, sqlite, batchSize);
      outboxBatches += 1;
      totalOutboxProcessed += batchRes.processed;
      totalOutboxFailed += batchRes.failed;

      if (batchRes.processed === 0) {
        console.warn('[InitialSync] Stopping outbox drain because batch made zero progress.', batchRes);
        break;
      }
    }

    // 2. Push core normalized pg_* tables + CORE_STATE (secrets redacted) + mind learning + EXTENDED_SQLITE_TABLES_GZ_V1 (once, non-destructive)
    const snapshotOk = await pushInstitutionSnapshotToPostgres(sqlite, pool);

    // 3. Wait for any queued in-memory mirror promises spawned during push
    await flushMindLearningMirrorQueue(15_000);

    // 4. Re-read exact live counts directly from PostgreSQL + run full non-destructive self-test
    const selfTest = await runPostgresInternalSelfTest(sqlite, pool);
    const localOutboxAfter = sqlite
      .prepare(`SELECT status, COUNT(*) AS c FROM pg_mind_sync_outbox GROUP BY status ORDER BY status`)
      .all();

    console.log(
      JSON.stringify(
        {
          completedAt: new Date().toISOString(),
          snapshotOk,
          extendedSnapshotKey: EXTENDED_SNAPSHOT_KEY,
          outboxDrain: {
            batches: outboxBatches,
            processed: totalOutboxProcessed,
            failed: totalOutboxFailed,
          },
          localOutboxAfter,
          postgresSelfTestAfter: selfTest,
        },
        null,
        2
      )
    );

    if (!selfTest.overallOk || !snapshotOk || totalOutboxFailed > 0) {
      process.exitCode = 1;
    }
  } finally {
    sqlite.close();
  }
}

main().catch((err) => {
  console.error('[InitialSync] FAILED:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
