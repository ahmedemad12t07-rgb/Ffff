/**
 * PostgreSQL Repository Adapter for EMP_005_QUANT
 * Supports both Render PostgreSQL (DATABASE_URL) and discrete SQL_HOST/SQL_USER/SQL_PASSWORD/SQL_DB_NAME
 * via the shared server/persistence/postgresStore.ts pool health provider.
 */
import { getPostgresPoolHealth, isPostgresConfigured } from '../../../server/persistence/postgresStore.ts';

export interface PostgresConnectionStatus {
  configured: boolean;
  connected: boolean;
  status: 'CONNECTED' | 'CONFIGURED_DISCONNECTED_USING_SQLITE_ACTIVE' | 'NOT_PROVISIONED_USING_SQLITE_ACTIVE';
  migrationFile: string;
  requiredEnvVars: string[];
  configSource: 'DATABASE_URL' | 'SQL_VARS' | 'NONE';
  reason: string;
}

export function getPostgresConnectionStatus(): PostgresConnectionStatus {
  const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
  const hasSqlVars = Boolean(
    process.env.SQL_HOST?.trim() &&
      process.env.SQL_USER?.trim() &&
      process.env.SQL_PASSWORD?.trim() &&
      process.env.SQL_DB_NAME?.trim()
  );
  const configured = isPostgresConfigured() || hasDatabaseUrl || hasSqlVars;
  const configSource: PostgresConnectionStatus['configSource'] = hasDatabaseUrl
    ? 'DATABASE_URL'
    : hasSqlVars
      ? 'SQL_VARS'
      : 'NONE';

  const poolHealth = getPostgresPoolHealth();
  const connected = configured && poolHealth.connected && poolHealth.schemaReady && !poolHealth.lastError;

  const status: PostgresConnectionStatus['status'] = connected
    ? 'CONNECTED'
    : configured
      ? 'CONFIGURED_DISCONNECTED_USING_SQLITE_ACTIVE'
      : 'NOT_PROVISIONED_USING_SQLITE_ACTIVE';

  const reason = connected
    ? `PostgreSQL connected via ${configSource} (schemaReady=true).`
    : configured
      ? `PostgreSQL configured via ${configSource} but pool not active yet${poolHealth.lastError ? ` (${poolHealth.lastError})` : ''}; SQLite active fallback running safely.`
      : 'PostgreSQL not configured (DATABASE_URL / SQL_* absent); active persistence runs on SQLite + local storage manifests while PostgreSQL DDL migration is included.';

  return {
    configured,
    connected,
    status,
    migrationFile: 'EMP_005_QUANT/database/migrations/001_emp005_initial.sql',
    requiredEnvVars: ['DATABASE_URL'],
    configSource,
    reason,
  };
}
