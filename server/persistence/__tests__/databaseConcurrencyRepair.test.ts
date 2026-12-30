import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import {
  getSqliteConcurrencyStats,
  runSerializedSqliteBackup,
  runWithSqliteAsyncWriteLock,
  withSqliteBusyRetryAsync,
  withSqliteReadConnection,
} from '../../db.ts';
import { importSafeBundleResumably, SAFE_SYNC_BUNDLE_FORMAT } from '../adminSyncManager.ts';
import {
  flushPostgresSync,
  getPostgresPoolConcurrencyStats,
  hydrateExtendedSqliteSnapshotFromPostgres,
  pushExtendedSqliteSnapshotToPostgres,
  schedulePostgresSnapshotSync,
  withPostgresTransaction,
} from '../postgresStore.ts';
import {
  executeCanonicalResearchOn6YrArchiveAsync,
  validateAndResolveFamilyParameters,
  type CanonicalResearchContract,
} from '../../engines/canonicalResearchContract.ts';
import {
  getDukascopyStrictIsOosSplit,
  isDukascopyArchiveAvailable,
} from '../../engines/dukascopyArchiveAdapter.ts';
import { EXTERNAL_EXECUTION_BOUNDS } from '../../engines/externalResearchComputeContract.ts';
import { getActiveResearchCycleStatus } from '../../engines/strategicResearchOrchestrator.ts';
import { getRuntimeComputeProfile } from '../../utils/runtimeProfile.ts';

const tempFilesToCleanup: string[] = [];

function createIsolatedWalTestDb(prefix: string): Database.Database {
  const filePath = path.join(
    os.tmpdir(),
    `${prefix}_${process.pid}_${crypto.randomBytes(4).toString('hex')}.db`
  );
  tempFilesToCleanup.push(filePath);
  const instance = new Database(filePath, { timeout: 15_000 });
  instance.pragma('journal_mode = WAL');
  instance.pragma('busy_timeout = 15000');
  instance.pragma('wal_autocheckpoint = 1000');
  instance.pragma('foreign_keys = ON');
  instance.exec(`
    CREATE TABLE IF NOT EXISTS emp005_experiments (
      id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS parent_entities (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS child_records (
      id TEXT PRIMARY KEY,
      parent_id TEXT NOT NULL REFERENCES parent_entities(id),
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pg_mind_sync_outbox (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'PENDING',
      payload_json TEXT NOT NULL DEFAULT '{}'
    );
  `);
  return instance;
}

function createInMemoryMockPgPool(maxConcurrency = 4) {
  const snapshots = new Map<string, string>();
  let checkedOut = 0;
  let maxObservedCheckedOut = 0;
  const waiters: Array<() => void> = [];

  const acquireClient = async () => {
    if (checkedOut >= maxConcurrency) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    checkedOut += 1;
    maxObservedCheckedOut = Math.max(maxObservedCheckedOut, checkedOut);
    let released = false;
    let inTx = false;
    let rolledBack = false;
    let committed = false;

    const client = {
      async query(sql: string, params?: unknown[]) {
        await new Promise((r) => setTimeout(r, 2));
        if (sql === 'BEGIN') {
          inTx = true;
          return { rows: [], rowCount: 0 };
        }
        if (sql === 'COMMIT') {
          inTx = false;
          committed = true;
          return { rows: [], rowCount: 0 };
        }
        if (sql === 'ROLLBACK') {
          inTx = false;
          rolledBack = true;
          return { rows: [], rowCount: 0 };
        }
        return pool.query(sql, params);
      },
      release(_err?: Error | boolean) {
        if (released) return;
        released = true;
        checkedOut = Math.max(0, checkedOut - 1);
        const next = waiters.shift();
        if (next) next();
      },
      _state: () => ({ released, inTx, rolledBack, committed }),
    };
    return client;
  };

  const pool = {
    async connect() {
      return acquireClient();
    },
    async query(sql: string, params?: unknown[]) {
      if (sql.includes('SELECT left(payload_json')) {
        const key = String(params?.[0] || '');
        const val = snapshots.get(key);
        return { rows: val ? [{ payload_json: val.slice(0, 65536) }] : [] };
      }
      if (sql.includes('SELECT octet_length(payload_json)')) {
        const key = String(params?.[0] || '');
        const val = snapshots.get(key);
        return { rows: val ? [{ payload_bytes: Buffer.byteLength(val, 'utf8') }] : [] };
      }
      if (sql.includes('SELECT payload_json FROM pg_institution_snapshots')) {
        const key = String(params?.[0] || '');
        const val = snapshots.get(key);
        return { rows: val ? [{ payload_json: val }] : [] };
      }
      if (sql.includes('INSERT INTO pg_institution_snapshots')) {
        const key = String(params?.[0] || '');
        const payload = String(params?.[1] || '');
        snapshots.set(key, payload);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('has_pending_deltas')) {
        return {
          rows: [{ has_pending_deltas: true, has_is_frozen: true, has_frozen_at: true }],
        };
      }
      if (sql.includes('information_schema.columns') || sql.includes('information_schema.tables')) {
        return {
          rows: [
            { table_name: 'pg_mind_weight_versions', column_name: 'is_frozen', exists_flag: true },
            { table_name: 'pg_mind_weight_versions', column_name: 'frozen_at', exists_flag: true },
            { table_name: 'pg_mind_sync_outbox', column_name: 'id', exists_flag: true },
          ],
        };
      }
      if (sql.includes('pg_mind_sync_outbox')) {
        return { rows: [{ count: 0, total: 0 }] };
      }
      return { rows: [] };
    },
    stats: () => ({
      snapshotsCount: snapshots.size,
      checkedOut,
      maxObservedCheckedOut,
    }),
  };

  return pool as unknown as Parameters<typeof pushExtendedSqliteSnapshotToPostgres>[1] & {
    stats: () => { snapshotsCount: number; checkedOut: number; maxObservedCheckedOut: number };
  };
}

afterAll(() => {
  for (const base of tempFilesToCleanup) {
    for (const suffix of ['', '-wal', '-shm', '-journal', '.bkp1', '.bkp2', '.bkp3', '.bkp4']) {
      try {
        if (fs.existsSync(`${base}${suffix}`)) fs.unlinkSync(`${base}${suffix}`);
      } catch {
        // ignore cleanup error
      }
    }
  }
});

describe('Database Connection Concurrency & Lock Contention Institution-Wide Repair', () => {
  it('Test 1: Parallel SQLite reads via dedicated WAL read connections never contend or leak handles', async () => {
    const testDb = createIsolatedWalTestDb('conc_reads');
    const ins = testDb.prepare(
      `INSERT INTO emp005_experiments (id, payload, seq, updated_at) VALUES (?, ?, ?, ?)`
    );
    const now = new Date().toISOString();
    testDb.transaction(() => {
      for (let i = 0; i < 400; i++) {
        ins.run(`R-${i}`, `payload-${i}-${'A'.repeat(256)}`, i, now);
      }
    })();

    const beforeStats = getSqliteConcurrencyStats();
    const results = await Promise.all(
      Array.from({ length: 48 }, (_, idx) =>
        withSqliteReadConnection(testDb, (readConn) => {
          const row = readConn
            .prepare(`SELECT COUNT(*) AS cnt, MAX(seq) AS maxSeq FROM emp005_experiments`)
            .get() as { cnt: number; maxSeq: number };
          return { idx, cnt: row.cnt, maxSeq: row.maxSeq };
        })
      )
    );
    const afterStats = getSqliteConcurrencyStats();

    expect(results).toHaveLength(48);
    expect(results.every((r) => r.cnt === 400 && r.maxSeq === 399)).toBe(true);
    expect(afterStats.activeReadConnections).toBe(0);
    expect(afterStats.readConnectionsOpened - beforeStats.readConnectionsOpened).toBe(48);
    expect(afterStats.readConnectionsClosed - beforeStats.readConnectionsClosed).toBe(48);

    testDb.close();
  });

  it('Test 2: High-concurrency async write storms execute cleanly with zero SQLITE_BUSY or lost updates', async () => {
    const testDb = createIsolatedWalTestDb('conc_writes');
    const writeStmt = testDb.prepare(
      `INSERT INTO emp005_experiments (id, payload, seq, updated_at) VALUES (?, ?, ?, ?)`
    );

    const workers = 20;
    const perWorker = 40;
    await Promise.all(
      Array.from({ length: workers }, async (_, w) => {
        for (let i = 0; i < perWorker; i++) {
          await new Promise((r) => setImmediate(r));
          await withSqliteBusyRetryAsync(() => {
            writeStmt.run(`W-${w}-${i}`, `data-${w}-${i}`, w * 100 + i, new Date().toISOString());
          });
        }
      })
    );

    const countRow = testDb.prepare(`SELECT COUNT(*) AS c FROM emp005_experiments`).get() as { c: number };
    expect(countRow.c).toBe(workers * perWorker);
    testDb.close();
  });

  it('Test 3: Mixed simultaneous reads & writes during snapshot streaming produce ZERO "Database connection is busy" errors (file WAL + :memory:)', async () => {
    // 3A. File-backed WAL DB
    const fileDb = createIsolatedWalTestDb('conc_stream_file');
    const ins = fileDb.prepare(
      `INSERT INTO emp005_experiments (id, payload, seq, updated_at) VALUES (?, ?, ?, ?)`
    );
    const bigPad = 'Z'.repeat(4096);
    const now = new Date().toISOString();
    fileDb.transaction(() => {
      for (let i = 0; i < 800; i++) {
        ins.run(`INIT-${i}`, `${bigPad}-${i}`, i, now);
      }
    })();

    const mockPool = createInMemoryMockPgPool(4);
    let busyErrors = 0;
    let readsOk = 0;
    let writesOk = 0;
    let stop = false;

    const rwStorm = async () => {
      while (!stop) {
        try {
          fileDb.prepare(`SELECT COUNT(*) AS c FROM emp005_experiments`).get();
          readsOk += 1;
        } catch (err) {
          if (String((err as Error)?.message || '').includes('busy executing a query')) {
            busyErrors += 1;
          }
          throw err;
        }
        try {
          fileDb
            .prepare(`INSERT OR REPLACE INTO emp005_experiments (id, payload, seq, updated_at) VALUES (?, ?, ?, ?)`)
            .run(`LIVE-${writesOk}`, `live-ok-${writesOk}`, writesOk, new Date().toISOString());
          writesOk += 1;
        } catch (err) {
          if (String((err as Error)?.message || '').includes('busy executing a query')) {
            busyErrors += 1;
          }
          throw err;
        }
        await new Promise((r) => setImmediate(r));
      }
    };

    const stormPromise = rwStorm();
    const pushRes = await pushExtendedSqliteSnapshotToPostgres(fileDb, mockPool as never, { force: true });
    stop = true;
    await stormPromise;

    expect(pushRes.pushed).toBe(true);
    expect(pushRes.totalRows).toBeGreaterThanOrEqual(800);
    expect(busyErrors).toBe(0);
    expect(readsOk).toBeGreaterThan(5);
    expect(writesOk).toBeGreaterThan(5);

    // 3B. Pure :memory: SQLite DB (single underlying handle — must NEVER leave stmt.iterate() open across await)
    const memDb = new Database(':memory:');
    memDb.exec(`CREATE TABLE emp005_experiments (id TEXT PRIMARY KEY, payload TEXT NOT NULL)`);
    const insMem = memDb.prepare(`INSERT INTO emp005_experiments (id, payload) VALUES (?, ?)`);
    memDb.transaction(() => {
      for (let i = 0; i < 600; i++) {
        insMem.run(`MEM-${i}`, `${bigPad}-${i}`);
      }
    })();

    let memBusyErrors = 0;
    let memWritesOk = 0;
    let memStop = false;
    const memWriter = async () => {
      while (!memStop) {
        try {
          memDb
            .prepare(`INSERT OR REPLACE INTO emp005_experiments (id, payload) VALUES (?, ?)`)
            .run(`MEM-LIVE-${memWritesOk}`, 'ok');
          memWritesOk += 1;
        } catch (err) {
          if (String((err as Error)?.message || '').includes('busy executing a query')) {
            memBusyErrors += 1;
          }
          throw err;
        }
        await new Promise((r) => setImmediate(r));
      }
    };
    const memWriterPromise = memWriter();
    const memPushRes = await pushExtendedSqliteSnapshotToPostgres(memDb, mockPool as never, { force: true });
    memStop = true;
    await memWriterPromise;

    expect(memPushRes.pushed).toBe(true);
    expect(memBusyErrors).toBe(0);
    expect(memWritesOk).toBeGreaterThan(1);

    memDb.close();
    fileDb.close();
  });

  it('Test 4: Multiple research engine runs execute concurrently with SQLite writes and PG snapshot push without contention while preserving performance limits', async () => {
    expect(EXTERNAL_EXECUTION_BOUNDS.maxBatchSize).toBe(120);
    expect(EXTERNAL_EXECUTION_BOUNDS.maxMcPaths).toBeGreaterThanOrEqual(20_000);
    expect(EXTERNAL_EXECUTION_BOUNDS.maxBootstrapIterations).toBeGreaterThanOrEqual(20_000);

    const testDb = createIsolatedWalTestDb('conc_research');
    const mockPool = createInMemoryMockPgPool(4);
    const researchWrite = testDb.prepare(
      `INSERT OR REPLACE INTO emp005_experiments (id, payload, seq, updated_at) VALUES (?, ?, ?, ?)`
    );

    if (isDukascopyArchiveAvailable('H4')) {
      const split = getDukascopyStrictIsOosSplit('H4');
      const makeContract = (
        id: string,
        family: 'DONCHIAN_EMA_TREND' | 'BOLLINGER_RSI_REVERSION',
        params: Record<string, number>,
        seed: number
      ): CanonicalResearchContract => ({
        strategyId: id,
        strategyCode: id,
        strategyVersion: '2.0.0',
        hypothesisId: id,
        family,
        provenance: {
          ownerUnit: 'EMP-005',
          taskId: null,
          experimentId: null,
          createdAtUtc: new Date().toISOString(),
        },
        instrument: 'XAUUSD',
        timeframe: 'H4',
        entryRules: ['Causal signal'],
        exitRules: ['SL/TP/MaxHold'],
        stopLossLogic: 'ATR',
        takeProfitLogic: 'RR',
        positionSizingAssumptions: { riskPerTradePct: 0.5, contractSizeOz: 100 },
        costModel: {
          bidAskTreatment: 'HISTORICAL_PER_BAR_BID_ASK',
          spreadPipsFallback: 2.2,
          commissionPerLotUsd: 7.0,
          slippagePerSideUsd: 0.05,
          swapPerNightUsd: 3.5,
        },
        executionTiming: 'NEXT_BAR_OPEN_CAUSAL',
        parameters: validateAndResolveFamilyParameters(family, params).effectiveParameters,
        allowedSessions: ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
        maxSpreadUsdFilter: 0.9,
        requireMtfAlignment: true,
        seed,
      });

      const c1Spec = makeContract(
        'CONC-DONT-H4',
        'DONCHIAN_EMA_TREND',
        { donchianPeriod: 20, trendEma: 55, atrPeriod: 14, atrMultSl: 1.8, rrRatio: 2.2, maxHoldBars: 72 },
        101
      );
      const c2Spec = makeContract(
        'CONC-BBRS-H4',
        'BOLLINGER_RSI_REVERSION',
        { bbPeriod: 20, zScoreEntry: 2.0, rsiPeriod: 14, rsiMin: 30, rsiMax: 70, atrPeriod: 14, atrMultSl: 1.5, rrRatio: 1.8, maxHoldBars: 48 },
        102
      );

      const [r1, r2, push] = await Promise.all([
        executeCanonicalResearchOn6YrArchiveAsync(c1Spec, {
          preloadedSplit: split,
          mcPaths: 150,
          bootstrapIterations: 150,
          totalFamilyTrials: 9,
        }).then((res) => {
          researchWrite.run(res.contractHash, JSON.stringify({ oosTrades: res.validation.oosMetrics.totalTrades }), 1, new Date().toISOString());
          return res;
        }),
        executeCanonicalResearchOn6YrArchiveAsync(c2Spec, {
          preloadedSplit: split,
          mcPaths: 150,
          bootstrapIterations: 150,
          totalFamilyTrials: 9,
        }).then((res) => {
          researchWrite.run(`${res.contractHash}-2`, JSON.stringify({ oosTrades: res.validation.oosMetrics.totalTrades }), 2, new Date().toISOString());
          return res;
        }),
        pushExtendedSqliteSnapshotToPostgres(testDb, mockPool as never, { force: true }),
      ]);

      expect(r1.contractHash).toHaveLength(64);
      expect(r2.contractHash).toHaveLength(64);
      expect(typeof push.totalRows).toBe('number');
    }

    expect(getActiveResearchCycleStatus().inFlight).toBe(false);
    testDb.close();
  }, 60_000);

  it('Test 5: Concurrent background jobs (backup serialization, hydration restore lock, admin bundle import, snapshot sync) succeed without PRAGMA or lock conflict', async () => {
    const fileDb = createIsolatedWalTestDb('conc_bg');
    fileDb.prepare(`INSERT INTO parent_entities (id, label) VALUES (?, ?)`).run('PAR-1', 'Parent 1');
    for (let i = 0; i < 150; i++) {
      fileDb
        .prepare(`INSERT INTO child_records (id, parent_id, updated_at) VALUES (?, ?, ?)`)
        .run(`CHD-${i}`, 'PAR-1', new Date().toISOString());
    }

    const mockPool = createInMemoryMockPgPool(4);
    await pushExtendedSqliteSnapshotToPostgres(fileDb, mockPool as never, { force: true });

    // Prepare a clean empty target DB and run concurrent hydration + serialized backups + bundle import + snapshot push
    const targetDb = createIsolatedWalTestDb('conc_bg_target');
    targetDb.prepare(`INSERT INTO parent_entities (id, label) VALUES (?, ?)`).run('PAR-1', 'Parent 1');

    const bundlePayload = {
      format: SAFE_SYNC_BUNDLE_FORMAT,
      exportedAtUtc: new Date().toISOString(),
      extendedTables: {
        emp005_experiments: [
          { id: 'BND-1', payload: 'bundle-row-1', seq: 1, updated_at: new Date().toISOString() },
          { id: 'BND-2', payload: 'bundle-row-2', seq: 2, updated_at: new Date().toISOString() },
        ],
      },
      mindTables: {},
      outboxPendingRows: [],
    };
    const rawJson = JSON.stringify(bundlePayload);
    const payloadSha256 = crypto.createHash('sha256').update(rawJson, 'utf8').digest('hex');
    const bundleBase64 = zlib.gzipSync(Buffer.from(rawJson, 'utf8')).toString('base64');

    const bkpPath1 = `${targetDb.name}.bkp1`;
    const bkpPath2 = `${targetDb.name}.bkp2`;

    const [hydRes, impRes, bkpRes1, bkpRes2, pushRes] = await Promise.all([
      hydrateExtendedSqliteSnapshotFromPostgres(targetDb, mockPool as never),
      importSafeBundleResumably(
        targetDb,
        {
          stage: 'IMPORT_BUNDLE',
          bundleBase64,
          expectedSha256: payloadSha256,
        },
        mockPool as never
      ),
      runSerializedSqliteBackup(targetDb, bkpPath1),
      runSerializedSqliteBackup(targetDb, bkpPath2),
      pushExtendedSqliteSnapshotToPostgres(fileDb, mockPool as never, { force: true }),
    ]);

    expect(hydRes.hydrated).toBe(true);
    expect(hydRes.rowsRestored).toBeGreaterThanOrEqual(150);
    expect(impRes.ok).toBe(true);
    expect(impRes.imported?.extendedRowsInserted).toBe(2);
    expect(bkpRes1.totalPages).toBeGreaterThan(0);
    expect(bkpRes2.totalPages).toBeGreaterThan(0);
    expect(pushRes.pushed).toBe(true);

    // Foreign key pragma MUST be cleanly ON after concurrent async write-locked restores
    expect(Number(targetDb.pragma('foreign_keys', { simple: true }))).toBe(1);

    // Verify flushPostgresSync + schedulePostgresSnapshotSync handle rapid coalescing cleanly
    schedulePostgresSnapshotSync(fileDb);
    schedulePostgresSnapshotSync(fileDb);
    await flushPostgresSync(fileDb, 500);

    targetDb.close();
    fileDb.close();
  });

  it('Test 6: PostgreSQL pool contention stress (30 concurrent transactions over max=4 pool) completes with zero leaked clients', async () => {
    const pool = createInMemoryMockPgPool(4);
    const beforePg = getPostgresPoolConcurrencyStats();

    const outcomes = await Promise.all(
      Array.from({ length: 30 }, (_, idx) =>
        withPostgresTransaction(pool as never, async (client) => {
          await client.query(`INSERT INTO pg_institution_snapshots (snapshot_key, payload_json) VALUES ($1, $2)`, [
            `TX_KEY_${idx}`,
            `val_${idx}`,
          ]);
          return idx;
        })
      )
    );

    const afterPg = getPostgresPoolConcurrencyStats();
    const poolStats = pool.stats();

    expect(outcomes).toHaveLength(30);
    expect(poolStats.maxObservedCheckedOut).toBeLessThanOrEqual(4);
    expect(poolStats.checkedOut).toBe(0);
    expect(afterPg.activeCheckedOutClients).toBe(0);
    expect(afterPg.totalTransactionsCommitted - beforePg.totalTransactionsCommitted).toBe(30);
  });

  it('Test 7: Transaction error triggers clean ROLLBACK even when ROLLBACK drops, preserving root error and releasing PG client', async () => {
    let releaseCalls = 0;
    let releaseDestroyArg: unknown = null;
    const flakyPool = {
      async connect() {
        return {
          async query(sql: string) {
            if (sql === 'BEGIN') return { rows: [], rowCount: 0 };
            if (sql === 'ROLLBACK') throw new Error('Connection terminated unexpectedly');
            throw new Error('ROOT_BUSINESS_CONSTRAINT_VIOLATION');
          },
          release(err?: Error | boolean) {
            releaseCalls += 1;
            releaseDestroyArg = err;
          },
        };
      },
    };

    await expect(
      withPostgresTransaction(flakyPool as never, async (client) => {
        await client.query('INSERT INTO test VALUES (1)');
      })
    ).rejects.toThrow('ROOT_BUSINESS_CONSTRAINT_VIOLATION');

    expect(releaseCalls).toBe(1);
    expect(releaseDestroyArg).toBeUndefined();

    // Also test transient drop during query sets destroy=true
    let dropReleaseCalls = 0;
    let dropReleaseArg: unknown = null;
    const droppingPool = {
      async connect() {
        return {
          async query(sql: string) {
            if (sql === 'BEGIN') return { rows: [], rowCount: 0 };
            if (sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
            throw new Error('Connection terminated unexpectedly');
          },
          release(err?: Error | boolean) {
            dropReleaseCalls += 1;
            dropReleaseArg = err;
          },
        };
      },
    };
    await expect(
      withPostgresTransaction(droppingPool as never, async (client) => {
        await client.query('SELECT 1');
      })
    ).rejects.toThrow('Connection terminated unexpectedly');
    expect(dropReleaseCalls).toBe(1);
    expect(dropReleaseArg).toBe(true);
  });

  it('Test 8: Data integrity under concurrent writes + async write-lock guarantees zero duplicates, zero lost writes, and intact SQLite integrity', async () => {
    const testDb = createIsolatedWalTestDb('conc_integrity');
    const totalOps = 250;
    const ins = testDb.prepare(
      `INSERT INTO emp005_experiments (id, payload, seq, updated_at) VALUES (?, ?, ?, ?)`
    );

    await Promise.all(
      Array.from({ length: totalOps }, (_, i) =>
        runWithSqliteAsyncWriteLock(testDb, async () => {
          await new Promise((r) => setImmediate(r));
          ins.run(`UNIQ-${i}`, `val-${i}`, i, new Date().toISOString());
        })
      )
    );

    const rowStats = testDb
      .prepare(`SELECT COUNT(*) AS total, COUNT(DISTINCT id) AS uniq FROM emp005_experiments`)
      .get() as { total: number; uniq: number };
    const integrity = testDb.pragma('quick_check(1)') as Array<{ quick_check: string }>;
    const fkCheck = testDb.pragma('foreign_key_check') as Array<unknown>;

    expect(rowStats.total).toBe(totalOps);
    expect(rowStats.uniq).toBe(totalOps);
    expect(integrity[0]?.quick_check).toBe('ok');
    expect(fkCheck).toHaveLength(0);
    testDb.close();
  });

  it('Test 9: Connection & busy error recovery automatically retries SQLITE_BUSY / busy-query faults and logs recovery metrics', async () => {
    const before = getSqliteConcurrencyStats();
    let attempts = 0;
    const recoveredValue = await withSqliteBusyRetryAsync(async () => {
      attempts += 1;
      if (attempts < 3) {
        throw Object.assign(new Error('This database connection is busy executing a query'), {
          code: 'SQLITE_BUSY',
        });
      }
      return 'RECOVERED_OK';
    }, { maxRetries: 5, baseDelayMs: 5 });

    const after = getSqliteConcurrencyStats();
    expect(recoveredValue).toBe('RECOVERED_OK');
    expect(attempts).toBe(3);
    expect(after.busyRetries - before.busyRetries).toBe(2);
    expect(after.busyErrorsRecovered - before.busyErrorsRecovered).toBe(1);
  });

  it('Test 10: Regression check confirms zero open stmt.iterate() across await, high SQLite busy_timeout, and preserved runtime compute ceilings', () => {
    const pgStorePath = path.resolve(process.cwd(), 'server', 'persistence', 'postgresStore.ts');
    const src = fs.readFileSync(pgStorePath, 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    // Ensure executable stmt.iterate() was completely removed from postgresStore streaming export
    expect(codeOnly).not.toContain('stmt.iterate(');
    expect(codeOnly).not.toContain('.iterate(');

    const stats = getSqliteConcurrencyStats();
    expect(stats.journalMode).toBe('WAL');
    expect(stats.busyTimeoutMs).toBeGreaterThanOrEqual(15_000);
    expect(stats.unrecoveredBusyErrors).toBe(0);

    const orchestratorPath = path.resolve(process.cwd(), 'server', 'engines', 'strategicResearchOrchestrator.ts');
    const orchestratorSrc = fs.readFileSync(orchestratorPath, 'utf8');
    expect(orchestratorSrc).toContain('const MAX_BATCH_SIZE = 120;');

    const runtimeProfile = getRuntimeComputeProfile();
    expect(runtimeProfile.recommendedPgPoolMax).toBeGreaterThanOrEqual(2);
    expect(EXTERNAL_EXECUTION_BOUNDS.maxBatchSize).toBe(120);
    expect(EXTERNAL_EXECUTION_BOUNDS.maxMcPaths).toBe(20_000);
    expect(EXTERNAL_EXECUTION_BOUNDS.maxBootstrapIterations).toBe(20_000);
  });
});
