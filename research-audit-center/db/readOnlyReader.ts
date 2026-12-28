import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const FORBIDDEN_SQL_PATTERN =
  /\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|CREATE|DROP|TRUNCATE|VACUUM|REINDEX|ATTACH|DETACH|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i;

export class ReadOnlyAuditViolationError extends Error {
  readonly code = 'READ_ONLY_AUDIT_VIOLATION';
  constructor(message: string) {
    super(message);
    this.name = 'ReadOnlyAuditViolationError';
  }
}

export function resolveOperationalDbPath(): string {
  const explicit = process.env.SUPREME_GOLD_DB_PATH?.trim();
  if (explicit) return path.resolve(explicit);
  return path.resolve(process.cwd(), 'data', 'supreme_gold.db');
}

export function assertReadOnlySql(sql: string): void {
  const trimmed = sql.trim();
  if (!trimmed) {
    throw new ReadOnlyAuditViolationError('Empty SQL query rejected.');
  }
  const stripped = trimmed.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
  // Disallow multi-statement injection
  const withoutTrailingSemi = stripped.replace(/;+$/, '');
  if (withoutTrailingSemi.includes(';')) {
    throw new ReadOnlyAuditViolationError('Multi-statement SQL rejected in READ-ONLY audit mode.');
  }
  if (!/^(SELECT|WITH|PRAGMA\s+(table_info|table_xinfo|query_only))\b/i.test(withoutTrailingSemi)) {
    throw new ReadOnlyAuditViolationError(
      `Only SELECT/WITH/PRAGMA table_info queries are permitted in READ-ONLY audit mode: ${withoutTrailingSemi.slice(0, 60)}`
    );
  }
  if (FORBIDDEN_SQL_PATTERN.test(withoutTrailingSemi)) {
    throw new ReadOnlyAuditViolationError(
      `Mutating SQL keyword rejected in READ-ONLY audit mode: ${withoutTrailingSemi.slice(0, 60)}`
    );
  }
}

export class ReadOnlyAuditReader {
  private readonly dbPath: string;
  private db: Database.Database | null = null;
  private tableCache: Set<string> | null = null;

  constructor(dbPath?: string) {
    this.dbPath = dbPath ? path.resolve(dbPath) : resolveOperationalDbPath();
  }

  getDbPathLabel(): string {
    return path.relative(process.cwd(), this.dbPath) || path.basename(this.dbPath);
  }

  open(): boolean {
    if (this.db) return true;
    if (!fs.existsSync(this.dbPath)) return false;
    try {
      const conn = new Database(this.dbPath, {
        readonly: true,
        fileMustExist: true,
      });
      conn.pragma('query_only = ON');
      this.db = conn;
      return true;
    } catch {
      this.db = null;
      return false;
    }
  }

  isOpen(): boolean {
    return Boolean(this.db);
  }

  close(): void {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // ignore close errors
      }
      this.db = null;
      this.tableCache = null;
    }
  }

  queryAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
    assertReadOnlySql(sql);
    if (!this.db && !this.open()) return [];
    return this.db!.prepare(sql).all(...params) as T[];
  }

  queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T | undefined {
    assertReadOnlySql(sql);
    if (!this.db && !this.open()) return undefined;
    return this.db!.prepare(sql).get(...params) as T | undefined;
  }

  listTables(): Set<string> {
    if (this.tableCache) return this.tableCache;
    if (!this.db && !this.open()) return new Set();
    const rows = this.queryAll<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`
    );
    this.tableCache = new Set(rows.map((r) => r.name));
    return this.tableCache;
  }

  hasTable(name: string): boolean {
    return this.listTables().has(name);
  }

  getTableColumns(tableName: string): Set<string> {
    if (!this.hasTable(tableName) || !/^[a-zA-Z0-9_]+$/.test(tableName)) return new Set();
    const rows = this.queryAll<{ name: string }>(`PRAGMA table_info("${tableName}")`);
    return new Set(rows.map((r) => r.name));
  }

  safeCount(tableName: string, whereSql?: string): number | null {
    if (!this.hasTable(tableName) || !/^[a-zA-Z0-9_]+$/.test(tableName)) return null;
    try {
      const sql = whereSql
        ? `SELECT COUNT(*) AS cnt FROM "${tableName}" WHERE ${whereSql}`
        : `SELECT COUNT(*) AS cnt FROM "${tableName}"`;
      const row = this.queryOne<{ cnt: number }>(sql);
      return Number(row?.cnt ?? 0);
    } catch {
      return null;
    }
  }

  safeMaxTimestamp(tableName: string, colName: string): string | null {
    if (!/^[a-zA-Z0-9_]+$/.test(tableName) || !/^[a-zA-Z0-9_]+$/.test(colName)) return null;
    if (!this.getTableColumns(tableName).has(colName)) return null;
    try {
      const row = this.queryOne<{ ts: string | number | null }>(
        `SELECT MAX("${colName}") AS ts FROM "${tableName}"`
      );
      if (row?.ts === null || row?.ts === undefined) return null;
      if (typeof row.ts === 'number') {
        return Number.isFinite(row.ts) ? new Date(row.ts).toISOString() : null;
      }
      return String(row.ts);
    } catch {
      return null;
    }
  }

  safeMinTimestamp(tableName: string, colName: string): string | null {
    if (!/^[a-zA-Z0-9_]+$/.test(tableName) || !/^[a-zA-Z0-9_]+$/.test(colName)) return null;
    if (!this.getTableColumns(tableName).has(colName)) return null;
    try {
      const row = this.queryOne<{ ts: string | number | null }>(
        `SELECT MIN("${colName}") AS ts FROM "${tableName}"`
      );
      if (row?.ts === null || row?.ts === undefined) return null;
      if (typeof row.ts === 'number') {
        return Number.isFinite(row.ts) ? new Date(row.ts).toISOString() : null;
      }
      return String(row.ts);
    } catch {
      return null;
    }
  }
}

export interface FileProbeResult {
  relativePath: string;
  exists: boolean;
  fileCount: number;
  totalBytes: number;
  lastModifiedAt: string | null;
}

export function probeFilesystemPath(relativePaths: string[]): {
  exists: boolean;
  fileCount: number;
  totalBytes: number;
  lastModifiedAt: string | null;
  details: FileProbeResult[];
} {
  const root = process.cwd();
  let fileCount = 0;
  let totalBytes = 0;
  let maxMtimeMs = 0;
  const details: FileProbeResult[] = [];

  const walk = (absPath: string): { count: number; bytes: number; maxMtime: number } => {
    let count = 0;
    let bytes = 0;
    let maxMtime = 0;
    try {
      const st = fs.statSync(absPath);
      if (st.isFile()) {
        return { count: 1, bytes: st.size, maxMtime: st.mtimeMs };
      }
      if (st.isDirectory()) {
        const entries = fs.readdirSync(absPath, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist' || entry.name === '__pycache__') {
            continue;
          }
          const sub = walk(path.join(absPath, entry.name));
          count += sub.count;
          bytes += sub.bytes;
          if (sub.maxMtime > maxMtime) maxMtime = sub.maxMtime;
        }
      }
    } catch {
      return { count: 0, bytes: 0, maxMtime: 0 };
    }
    return { count, bytes, maxMtime };
  };

  for (const rel of relativePaths) {
    const abs = path.resolve(root, rel);
    // Keep probing strictly inside workspace root
    if (!abs.startsWith(root)) {
      details.push({ relativePath: rel, exists: false, fileCount: 0, totalBytes: 0, lastModifiedAt: null });
      continue;
    }
    const exists = fs.existsSync(abs);
    if (!exists) {
      details.push({ relativePath: rel, exists: false, fileCount: 0, totalBytes: 0, lastModifiedAt: null });
      continue;
    }
    const res = walk(abs);
    fileCount += res.count;
    totalBytes += res.bytes;
    if (res.maxMtime > maxMtimeMs) maxMtimeMs = res.maxMtime;
    details.push({
      relativePath: rel,
      exists: true,
      fileCount: res.count,
      totalBytes: res.bytes,
      lastModifiedAt: res.maxMtime > 0 ? new Date(res.maxMtime).toISOString() : null,
    });
  }

  return {
    exists: fileCount > 0,
    fileCount,
    totalBytes,
    lastModifiedAt: maxMtimeMs > 0 ? new Date(maxMtimeMs).toISOString() : null,
    details,
  };
}

const SECRET_KEY_PATTERN = /(secret|token|password|api[_-]?key|private[_-]?key|authorization|cookie|credential)/i;

export function redactSensitiveAuditData<T>(input: T): T {
  if (input === null || input === undefined) return input;
  if (Array.isArray(input)) {
    return input.map((item) => redactSensitiveAuditData(item)) as unknown as T;
  }
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
      if (SECRET_KEY_PATTERN.test(key) && typeof val === 'string' && val.length > 0) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitiveAuditData(val);
      }
    }
    return out as T;
  }
  return input;
}
