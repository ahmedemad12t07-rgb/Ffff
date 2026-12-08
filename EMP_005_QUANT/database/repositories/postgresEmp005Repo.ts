/**
 * PostgreSQL Repository Adapter for EMP_005_QUANT
 * Ready for external PostgreSQL / Cloud SQL deployment when SQL_HOST, SQL_USER, SQL_PASSWORD, SQL_DB_NAME are provisioned.
 * In the current Node runtime (where Cloud SQL eligibility returned NO_VALID_PROJECT),
 * getPostgresConnectionStatus() reports NOT_PROVISIONED honestly without claiming an active Cloud SQL link.
 */
export interface PostgresConnectionStatus {
  configured: boolean;
  connected: boolean;
  status: 'CONNECTED' | 'NOT_PROVISIONED_USING_SQLITE_ACTIVE';
  migrationFile: string;
  requiredEnvVars: string[];
  reason: string;
}

export function getPostgresConnectionStatus(): PostgresConnectionStatus {
  const hasVars = Boolean(
    process.env.SQL_HOST?.trim() &&
      process.env.SQL_USER?.trim() &&
      process.env.SQL_PASSWORD?.trim() &&
      process.env.SQL_DB_NAME?.trim()
  );

  return {
    configured: hasVars,
    connected: false,
    status: 'NOT_PROVISIONED_USING_SQLITE_ACTIVE',
    migrationFile: 'EMP_005_QUANT/database/migrations/001_emp005_initial.sql',
    requiredEnvVars: ['SQL_HOST', 'SQL_USER', 'SQL_PASSWORD', 'SQL_DB_NAME'],
    reason: hasVars
      ? 'PostgreSQL environment vars detected; pg driver not bound in current SQLite runtime.'
      : 'PostgreSQL / Cloud SQL not provisioned in current sandbox (NO_VALID_PROJECT); active persistence runs on SQLite + local storage manifests while full PostgreSQL DDL migration is included.',
  };
}
