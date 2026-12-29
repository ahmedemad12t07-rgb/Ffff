import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import zlib from 'node:zlib';
import { db, initDatabase } from '../../db.ts';
import { ensureAllEmployeeSchemas } from '../../bootstrap/ensureAllEmployeeSchemas.ts';
import {
  EXTENDED_SNAPSHOT_KEY,
  hydrateExtendedSqliteSnapshotFromPostgres,
  hydrateFromPostgresOnDemand,
  pushExtendedSqliteSnapshotToPostgres,
  pushInstitutionSnapshotToPostgres,
  streamAllMarketDataFromPostgres,
} from '../../persistence/postgresStore.ts';
import {
  AUDIT_DB_PATH,
  getAuditDb,
  migrateLegacyAuditIntelligenceIfPresent,
} from '../../../audit-intelligence/db/auditStore.ts';
import {
  computeDerivDemoOrderLevels,
  derivEngine,
  normalizeDerivAuthorizeAccount,
} from '../../engines/derivEngine.ts';
import type { Pool } from 'pg';

function createMockSnapshotPool() {
  const snapshots = new Map<string, string>();
  const pgMarketData = new Map<string, Record<string, unknown>>();
  const queries: string[] = [];

  const mockPool = {
    query: async (sql: string, params?: unknown[]) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      queries.push(s);

      const leftMatch = s.match(/SELECT left\(payload_json,\s*(\d+)\)\s+AS\s+payload_json\s+FROM\s+pg_institution_snapshots/i);
      if (leftMatch || s.includes('SELECT payload_json FROM pg_institution_snapshots')) {
        const key = String(params?.[0] ?? 'CORE_STATE');
        const val = snapshots.get(key);
        const sliced = val && leftMatch ? val.slice(0, Number(leftMatch[1])) : val;
        return { rows: sliced ? [{ payload_json: sliced }] : [] };
      }
      if (s.includes('INSERT INTO pg_institution_snapshots')) {
        const key = s.includes("'CORE_STATE'") ? 'CORE_STATE' : String(params?.[0] ?? '');
        const val = s.includes("'CORE_STATE'") ? String(params?.[0] ?? '') : String(params?.[1] ?? '');
        snapshots.set(key, val);
        return { rows: [], rowCount: 1 };
      }
      if (s.includes('INSERT INTO pg_market_data')) {
        const symbols = (params?.[0] as string[]) || [];
        const timeframes = (params?.[1] as string[]) || [];
        const tsArr = (params?.[2] as number[]) || [];
        const opens = (params?.[3] as number[]) || [];
        const highs = (params?.[4] as number[]) || [];
        const lows = (params?.[5] as number[]) || [];
        const closes = (params?.[6] as number[]) || [];
        const vols = (params?.[7] as number[]) || [];
        const spreads = (params?.[8] as Array<number | null>) || [];
        const sources = (params?.[9] as string[]) || [];
        const demos = (params?.[10] as number[]) || [];
        for (let i = 0; i < symbols.length; i++) {
          const k = `${symbols[i]}|${timeframes[i]}|${tsArr[i]}|${sources[i]}`;
          pgMarketData.set(k, {
            symbol: symbols[i],
            timeframe: timeframes[i],
            ts: tsArr[i],
            open: opens[i],
            high: highs[i],
            low: lows[i],
            close: closes[i],
            volume: vols[i],
            spread: spreads[i],
            data_source: sources[i],
            is_demo: demos[i],
          });
        }
        return { rows: [], rowCount: symbols.length };
      }
      if (s.includes('SELECT DISTINCT timeframe FROM pg_market_data')) {
        const tfs = Array.from(new Set(Array.from(pgMarketData.values()).map((r) => String(r.timeframe))));
        return { rows: tfs.map((timeframe) => ({ timeframe })) };
      }
      if (s.includes('FROM pg_market_data WHERE timeframe = $1 ORDER BY ts DESC')) {
        const tf = String(params?.[0] ?? '');
        const limit = Number(params?.[1] ?? 300);
        const rows = Array.from(pgMarketData.values())
          .filter((r) => String(r.timeframe) === tf)
          .sort((a, b) => Number(b.ts) - Number(a.ts))
          .slice(0, limit);
        return { rows };
      }
      if (s.includes('FROM pg_market_data') && s.includes('ORDER BY ts DESC')) {
        const limit = Number(params?.[0] ?? 300);
        const rows = Array.from(pgMarketData.values())
          .sort((a, b) => Number(b.ts) - Number(a.ts))
          .slice(0, limit);
        return { rows };
      }
      if (s.includes('FROM pg_market_data') && s.includes('ORDER BY ts ASC')) {
        const limit = Number(params?.[params.length - 1] ?? 500);
        let rows = Array.from(pgMarketData.values()).sort((a, b) => {
          const dt = Number(a.ts) - Number(b.ts);
          if (dt !== 0) return dt;
          const ds = String(a.symbol).localeCompare(String(b.symbol));
          if (ds !== 0) return ds;
          const dtf = String(a.timeframe).localeCompare(String(b.timeframe));
          if (dtf !== 0) return dtf;
          return String(a.data_source).localeCompare(String(b.data_source));
        });
        if (s.includes('(ts, symbol, timeframe, data_source) >')) {
          const cTs = Number(params?.[params.length - 5] ?? 0);
          const cSym = String(params?.[params.length - 4] ?? '');
          const cTf = String(params?.[params.length - 3] ?? '');
          const cSrc = String(params?.[params.length - 2] ?? '');
          rows = rows.filter((r) => {
            const dt = Number(r.ts) - cTs;
            if (dt !== 0) return dt > 0;
            const ds = String(r.symbol).localeCompare(cSym);
            if (ds !== 0) return ds > 0;
            const dtf = String(r.timeframe).localeCompare(cTf);
            if (dtf !== 0) return dtf > 0;
            return String(r.data_source).localeCompare(cSrc) > 0;
          });
        }
        return { rows: rows.slice(0, limit) };
      }
      if (s.includes('SELECT 1')) {
        return { rows: [{ '?column?': 1 }] };
      }
      return { rows: [] };
    },
  } as unknown as Pool;

  return { mockPool, snapshots, pgMarketData, queries };
}

describe('Round 2 Phase 1 Verification (NEW-001..NEW-004)', () => {
  beforeEach(() => {
    initDatabase();
    ensureAllEmployeeSchemas();
  });

  it('NEW-001: initializes EMP-005..EMP-015 + emp010_session_snapshots and reports missing tables instead of silent skip', async () => {
    const res = ensureAllEmployeeSchemas();
    expect(res.failed).toEqual([]);
    expect(res.initialized).toEqual(
      expect.arrayContaining([
        'EMP-005',
        'EMP-006',
        'EMP-007',
        'EMP-008',
        'EMP-009',
        'EMP-010',
        'EMP-011',
        'EMP-012',
        'EMP-013',
        'EMP-014',
        'EMP-015',
        'AUDIT_INTELLIGENCE',
      ])
    );

    const hasEmp010 = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'emp010_session_snapshots'`)
      .get();
    expect(hasEmp010).toBeTruthy();

    // Hydrate into a fresh empty SQLite DB after ensuring schemas
    const freshDb = new Database(':memory:');
    freshDb.exec(`
      CREATE TABLE emp010_session_snapshots (
        id TEXT PRIMARY KEY,
        cycle_id TEXT,
        utc_time TEXT NOT NULL,
        hour_utc INTEGER NOT NULL,
        active_session TEXT NOT NULL,
        expected_liquidity TEXT NOT NULL,
        clarity TEXT NOT NULL,
        volatility_class TEXT NOT NULL,
        spread_usd REAL,
        typical_spread_usd REAL NOT NULL,
        spread_to_normal_ratio REAL,
        trade_eligibility TEXT NOT NULL,
        size_multiplier REAL NOT NULL,
        confidence_adjustment REAL NOT NULL,
        block_reason TEXT,
        warnings_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    const payloadTables = {
      emp010_session_snapshots: [
        {
          id: 'SNAP-PG-1',
          cycle_id: 'CYC-1',
          utc_time: '2026-12-24T00:00:00.000Z',
          hour_utc: 0,
          active_session: 'ASIAN',
          expected_liquidity: 'MEDIUM',
          clarity: 'CLEAR',
          volatility_class: 'NORMAL',
          spread_usd: 0.25,
          typical_spread_usd: 0.3,
          spread_to_normal_ratio: 0.83,
          trade_eligibility: 'ELIGIBLE',
          size_multiplier: 1,
          confidence_adjustment: 0,
          block_reason: null,
          warnings_json: '[]',
          created_at: '2026-12-24T00:00:00.000Z',
        },
      ],
      nonexistent_future_emp_table: [{ id: 'X1', val: 1 }],
    };

    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payloadTables), 'utf8'));
    const { mockPool, snapshots } = createMockSnapshotPool();
    snapshots.set(
      EXTENDED_SNAPSHOT_KEY,
      JSON.stringify({
        format: 'gzip-base64-json-v1',
        tableCount: 2,
        totalRows: 2,
        createdAt: '2026-12-24T00:00:00.000Z',
        data: gz.toString('base64'),
      })
    );

    const hyd = await hydrateExtendedSqliteSnapshotFromPostgres(freshDb, mockPool);
    expect(hyd.hydrated).toBe(true);
    expect(hyd.tableCounts.emp010_session_snapshots).toBe(1);
    expect(hyd.skippedMissingTables).toContain('nonexistent_future_emp_table');
    const restoredCount = (freshDb.prepare(`SELECT COUNT(*) AS c FROM emp010_session_snapshots`).get() as { c: number }).c;
    expect(restoredCount).toBe(1);
    freshDb.close();
  });

  it('NEW-002: syncs 3000+ market_data candles across M15/H1/H4 without truncation and guards audit shrinking', async () => {
    const { mockPool, pgMarketData, snapshots } = createMockSnapshotPool();

    const ins = db.prepare(`
      INSERT OR IGNORE INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
      VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, 100, 0.25, 'ROUND2_TEST_FEED', 0)
    `);
    const tfs = ['M15', 'H1', 'H4'] as const;
    const baseTs = 1700000000000;
    const tx = db.transaction(() => {
      for (let i = 0; i < 3000; i++) {
        const tf = tfs[i % 3];
        const ts = baseTs + i * 60_000;
        const p = 2600 + (i % 50) * 0.5;
        ins.run(tf, ts, p, p + 1, p - 1, p + 0.2);
      }
    });
    tx();

    const pushed = await pushInstitutionSnapshotToPostgres(db, mockPool);
    expect(pushed).toBe(true);
    expect(pgMarketData.size).toBeGreaterThanOrEqual(3000);

    // Pull back into an empty market_data table on a fresh DB
    const restoreDb = new Database(':memory:');
    restoreDb.exec(`
      CREATE TABLE market_data (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        symbol TEXT NOT NULL,
        timeframe TEXT NOT NULL,
        ts INTEGER NOT NULL,
        open REAL NOT NULL,
        high REAL NOT NULL,
        low REAL NOT NULL,
        close REAL NOT NULL,
        volume REAL NOT NULL DEFAULT 0,
        spread REAL,
        data_source TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        UNIQUE(symbol, timeframe, ts, data_source)
      );
    `);
    const hyd = await hydrateFromPostgresOnDemand(restoreDb, mockPool);
    expect(hyd.hydrated).toBe(true);
    // Bounded startup boot hydration pulls <= 300 candles per timeframe (3 timeframes = 900)
    expect(hyd.restoredCounts.marketData).toBe(900);

    // Full-history zero-truncation streaming restore must return all 3000+ candles
    let streamedTotal = 0;
    const streamRes = await streamAllMarketDataFromPostgres(
      { batchSize: 500, poolOverride: mockPool },
      (rows) => {
        streamedTotal += rows.length;
      }
    );
    expect(streamRes.totalRows).toBe(pgMarketData.size);
    expect(streamedTotal).toBe(pgMarketData.size);
    restoreDb.close();

    // Test audit shrink guard & cold-boot wipe guard
    const smallDb = new Database(':memory:');
    smallDb.exec(`
      CREATE TABLE emp009_audit_logs (id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
      CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT, updated_at TEXT NOT NULL);
      INSERT INTO emp009_audit_logs VALUES ('A1', '2026-12-24T00:00:00.000Z');
      INSERT INTO notes VALUES ('N1', 'v1', '2026-12-24T00:00:00.000Z'), ('N2', 'v2', '2026-12-24T00:00:00.000Z');
    `);
    const firstPush = await pushExtendedSqliteSnapshotToPostgres(smallDb, mockPool, { force: true });
    expect(firstPush.pushed).toBe(true);

    // Delete 1 mutable note -> allowed (not a cold-boot wipe)
    smallDb.prepare(`DELETE FROM notes WHERE id = 'N2'`).run();
    const afterNoteDelete = await pushExtendedSqliteSnapshotToPostgres(smallDb, mockPool);
    expect(afterNoteDelete.pushed).toBe(true);

    // Delete immutable audit row -> blocked by AUDIT_SHRINK_GUARD
    smallDb.prepare(`DELETE FROM emp009_audit_logs WHERE id = 'A1'`).run();
    const afterAuditDelete = await pushExtendedSqliteSnapshotToPostgres(smallDb, mockPool);
    expect(afterAuditDelete.pushed).toBe(false);
    expect(afterAuditDelete.skippedReason).toBe('AUDIT_SHRINK_GUARD');

    // Also test mutable row update on hydrate
    const remoteUpdatePayload = {
      notes: [{ id: 'N1', body: 'v2-remote', updated_at: '2026-12-25T00:00:00.000Z' }],
    };
    const gzUpd = zlib.gzipSync(Buffer.from(JSON.stringify(remoteUpdatePayload), 'utf8'));
    snapshots.set(
      EXTENDED_SNAPSHOT_KEY,
      JSON.stringify({
        format: 'gzip-base64-json-v1',
        tableCount: 1,
        totalRows: 1,
        createdAt: '2026-12-25T00:00:00.000Z',
        data: gzUpd.toString('base64'),
      })
    );
    const updHyd = await hydrateExtendedSqliteSnapshotFromPostgres(smallDb, mockPool);
    expect(updHyd.tableCounts.notes).toBe(1);
    const n1 = smallDb.prepare(`SELECT body FROM notes WHERE id = 'N1'`).get() as { body: string };
    expect(n1.body).toBe('v2-remote');

    // Verify BEFORE UPDATE ABORT triggers (e.g. emp004_datasets) do not crash extended snapshot restore
    // and foreign_keys pragma stays enabled after streaming restore + "data" in syncReason doesn't hijack range
    smallDb.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE emp004_datasets (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TRIGGER trg_emp004_datasets_no_update BEFORE UPDATE ON emp004_datasets
      BEGIN
        SELECT RAISE(ABORT, 'TRG_EMP004_DATASETS_NO_UPDATE');
      END;
      INSERT INTO emp004_datasets VALUES ('DS-1', 'local-v1', '2026-12-20T00:00:00.000Z');
    `);
    const trigPayload = {
      emp004_datasets: [
        { id: 'DS-1', name: 'remote-newer', created_at: '2026-12-26T00:00:00.000Z' },
        { id: 'DS-2', name: 'remote-new', created_at: '2026-12-26T00:00:00.000Z' },
      ],
    };
    const gzTrig = zlib.gzipSync(Buffer.from(JSON.stringify(trigPayload), 'utf8'));
    snapshots.set(
      EXTENDED_SNAPSHOT_KEY,
      JSON.stringify({
        format: 'gzip-base64-json-v1',
        tableCount: 1,
        totalRows: 2,
        syncReason: 'note with "data":"decoy" inside metadata',
        createdAt: '2026-12-26T00:00:00.000Z',
        data: gzTrig.toString('base64'),
      })
    );
    const trigHyd = await hydrateExtendedSqliteSnapshotFromPostgres(smallDb, mockPool);
    expect(trigHyd.hydrated).toBe(true);
    expect(trigHyd.tableCounts.emp004_datasets).toBe(1);
    expect(Number(smallDb.pragma('foreign_keys', { simple: true }))).toBe(1);

    smallDb.close();
    db.prepare(`DELETE FROM market_data WHERE data_source = 'ROUND2_TEST_FEED'`).run();
  });

  it('NEW-003: unifies Audit Intelligence schema into main DB and migrates legacy file non-destructively', async () => {
    const auditDb = getAuditDb();
    expect(auditDb).toBe(db);
    expect(AUDIT_DB_PATH).toBeTruthy();

    const tmpLegacy = path.join(os.tmpdir(), `legacy-audit-${Date.now()}.db`);
    const legacy = new Database(tmpLegacy);
    legacy.exec(`
      CREATE TABLE audit_runs (
        run_id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        started_at TEXT NOT NULL,
        completed_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        summary_json TEXT NOT NULL,
        self_audit_json TEXT NOT NULL,
        protection_json TEXT NOT NULL,
        unaccessible_json TEXT NOT NULL
      );
      INSERT INTO audit_runs VALUES (
        'RUN-LEGACY-1', 'FULL', '2026-12-20T00:00:00Z', '2026-12-20T00:01:00Z', 60000,
        '{}', '{}', '{}', '[]'
      );
    `);
    legacy.close();

    const mig = migrateLegacyAuditIntelligenceIfPresent(db, tmpLegacy);
    expect(mig.migrated).toBe(true);
    expect(mig.rowsCopied).toBe(1);
    expect(mig.legacyPreserved).toBe(true);
    expect(fs.existsSync(tmpLegacy)).toBe(true);

    const row = db.prepare(`SELECT run_id FROM audit_runs WHERE run_id = 'RUN-LEGACY-1'`).get();
    expect(row).toBeTruthy();

    db.prepare(`DELETE FROM audit_runs WHERE run_id = 'RUN-LEGACY-1'`).run();
    fs.unlinkSync(tmpLegacy);
  });

  it('NEW-004: enforces strict Deriv is_virtual, balance=0, VRT* guard, and directional BUY/SELL SL/TP', async () => {
    // is_virtual = 0 stays 0 (never turned into 1)
    const realAcct = normalizeDerivAuthorizeAccount({
      loginid: 'CR123456',
      balance: 500,
      currency: 'USD',
      is_virtual: 0,
    });
    expect(realAcct.is_virtual).toBe(0);
    expect(realAcct.balance).toBe(500);

    // is_virtual = 1 stays 1, balance = 0 stays 0 (never turned into 10000)
    const zeroDemo = normalizeDerivAuthorizeAccount({
      loginid: 'VRTC123456',
      balance: 0,
      currency: 'USD',
      is_virtual: 1,
    });
    expect(zeroDemo.is_virtual).toBe(1);
    expect(zeroDemo.balance).toBe(0);

    // balance = null rejected
    expect(() =>
      normalizeDerivAuthorizeAccount({ loginid: 'VRTC123456', balance: null, is_virtual: 1 })
    ).toThrow(/DERIV_INVALID_BALANCE/);

    // missing is_virtual rejected
    expect(() =>
      normalizeDerivAuthorizeAccount({ loginid: 'VRTC123456', balance: 100 })
    ).toThrow(/DERIV_INVALID_ACCOUNT_TYPE/);

    // BUY: SL < spot < TP
    const buy = computeDerivDemoOrderLevels('BUY', 2650, 50, 100);
    expect(buy.stopLoss).toBe(2645);
    expect(buy.takeProfit).toBe(2660);

    // SELL: TP < spot < SL
    const sell = computeDerivDemoOrderLevels('SELL', 2650, 50, 100);
    expect(sell.stopLoss).toBe(2655);
    expect(sell.takeProfit).toBe(2640);

    // Real account & non-VRT loginid rejected in executeDemoTrade
    const orig = (derivEngine as unknown as { accountInfo: unknown }).accountInfo;
    try {
      (derivEngine as unknown as { accountInfo: unknown }).accountInfo = {
        ...realAcct,
        is_virtual: 1,
        loginid: 'CR999999',
      };
      await expect(
        derivEngine.executeDemoTrade({ direction: 'BUY', amount: 10 })
      ).rejects.toThrow(/VRT/);

      (derivEngine as unknown as { accountInfo: unknown }).accountInfo = realAcct;
      await expect(
        derivEngine.executeDemoTrade({ direction: 'SELL', amount: 10 })
      ).rejects.toThrow(/VRT|حساباً تجريبياً/);
    } finally {
      (derivEngine as unknown as { accountInfo: unknown }).accountInfo = orig;
    }
  });
});
