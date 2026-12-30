/**
 * EMP-011 – PostgreSQL Adapter & Health Monitor
 * Uses `pg.Pool` when configured (`SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME` or `DATABASE_URL`).
 * Never silently substitutes volatile memory or reports CONNECTED without executing `SELECT 1`.
 */
import { Pool } from 'pg';

export interface PostgresHealthStatus {
  configured: boolean;
  connected: boolean;
  status: 'CONNECTED' | 'BLOCKED';
  blockerReason: string | null;
  migrationFile: string;
  prismaSchemaFile: string;
  requiredEnvVars: string[];
  checkedAtUtc: string;
}

let cachedPool: Pool | null = null;

export function isPostgresConfigured(): boolean {
  const hasObjectVars = Boolean(
    process.env.SQL_HOST?.trim() &&
      process.env.SQL_USER?.trim() &&
      process.env.SQL_PASSWORD?.trim() &&
      process.env.SQL_DB_NAME?.trim()
  );
  const hasConnString = Boolean(process.env.DATABASE_URL?.trim());
  return hasObjectVars || hasConnString;
}

export function getPostgresPool(): Pool | null {
  if (!isPostgresConfigured()) return null;
  if (!cachedPool) {
    const sharedOpts = {
      max: 12,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 30_000,
      query_timeout: 30_000,
      allowExitOnIdle: true,
    };
    if (process.env.SQL_HOST?.trim()) {
      cachedPool = new Pool({
        ...sharedOpts,
        host: process.env.SQL_HOST,
        user: process.env.SQL_USER,
        password: process.env.SQL_PASSWORD,
        database: process.env.SQL_DB_NAME,
      });
    } else {
      cachedPool = new Pool({
        ...sharedOpts,
        connectionString: process.env.DATABASE_URL,
      });
    }
    cachedPool.on('error', (err) => {
      console.error('EMP-011 PostgreSQL pool error:', err.message);
      const stale = cachedPool;
      cachedPool = null;
      if (stale) {
        void stale.end().catch(() => undefined);
      }
    });
  }
  return cachedPool;
}

export async function checkPostgresHealth(): Promise<PostgresHealthStatus> {
  const now = new Date().toISOString();
  const base: Omit<PostgresHealthStatus, 'connected' | 'status' | 'blockerReason'> = {
    configured: isPostgresConfigured(),
    migrationFile: 'EMP_011/database/migrations/001_emp011_initial.sql',
    prismaSchemaFile: 'EMP_011/database/schema/schema.prisma',
    requiredEnvVars: ['DATABASE_URL'],
    checkedAtUtc: now,
  };

  if (!base.configured) {
    return {
      ...base,
      connected: false,
      status: 'BLOCKED',
      blockerReason:
        'PostgreSQL is not configured in this environment. Set DATABASE_URL (canonical; legacy SQL_HOST/SQL_USER/SQL_PASSWORD/SQL_DB_NAME remain supported for backward compatibility) and run 001_emp011_initial.sql.',
    };
  }

  const pool = getPostgresPool();
  if (!pool) {
    return {
      ...base,
      connected: false,
      status: 'BLOCKED',
      blockerReason: 'Failed to initialize pg.Pool.',
    };
  }

  try {
    await pool.query('SELECT 1 AS ok');
    return {
      ...base,
      connected: true,
      status: 'CONNECTED',
      blockerReason: null,
    };
  } catch (err) {
    return {
      ...base,
      connected: false,
      status: 'BLOCKED',
      blockerReason: err instanceof Error ? err.message : 'PostgreSQL connection failed.',
    };
  }
}

export async function runPostgresTransactionWithRollback<T>(
  fn: (client: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) => Promise<T>
): Promise<T> {
  const pool = getPostgresPool();
  if (!pool) {
    throw new Error('POSTGRES_UNAVAILABLE_BLOCKED: Cannot start PostgreSQL transaction without provisioned database.');
  }
  const client = await pool.connect();
  let released = false;
  let destroyOnErr = false;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/Connection terminated|timeout|ECONNRESET|ETIMEDOUT|57P01/i.test(msg)) {
      destroyOnErr = true;
    }
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    if (!released) {
      released = true;
      try {
        (client as { release: (err?: Error | boolean) => void }).release(destroyOnErr ? true : undefined);
      } catch {
        // ignore double-release
      }
    }
  }
}
