import { ensureEmp005Database } from '../../EMP_005_QUANT/database/repositories/sqliteEmp005Repo.ts';
import { ensureEmp006Database } from '../../EMP_006_LIQUIDITY/backend_ts/db.ts';
import { ensureEmp007Database } from '../../EMP_007_EXECUTION/backend/db.ts';
import { ensureEmp008Database } from '../../EMP_008_NEWS/backend/db.ts';
import { ensureEmp009Database } from '../../EMP_009/src/database/db.ts';
import { ensureEmp010Database } from '../engines/emp010SessionEngine.ts';
import { ensureEmp011Database } from '../../EMP_011/database/sqliteStore.ts';
import { ensureEmp012Database } from '../../EMP_012/database/repositories/sqliteEmp012Repo.ts';
import { ensureEmp013Database } from '../../EMP_013/repositories/sqliteEmp013Repo.ts';
import { ensureEmp014Database } from '../../EMP_014/repositories/sqliteEmp014Repo.ts';
import { ensureEmp015Database } from '../../EMP_015/repositories/sqliteEmp015Repo.ts';
import { ensureAuditIntelligenceSchema } from '../../audit-intelligence/db/auditStore.ts';
import { ensureStrategicOrchestratorTables } from '../engines/strategicResearchOrchestrator.ts';
import { ensureStrategyResearchCheckpointTables } from '../engines/strategyDirectorEngine.ts';

export interface SchemaBootstrapResult {
  initialized: string[];
  failed: Array<{ module: string; error: string }>;
}

/**
 * Idempotently initializes all EMP-005..EMP-015, Audit Intelligence, and MGR-002
 * research orchestrator/checkpoint SQLite schemas BEFORE PostgreSQL cold-start
 * hydration runs so tables are never silently skipped.
 */
export function ensureAllEmployeeSchemas(): SchemaBootstrapResult {
  const steps: Array<[string, () => void]> = [
    ['EMP-005', ensureEmp005Database],
    ['EMP-006', ensureEmp006Database],
    ['EMP-007', ensureEmp007Database],
    ['EMP-008', ensureEmp008Database],
    ['EMP-009', ensureEmp009Database],
    ['EMP-010', ensureEmp010Database],
    ['EMP-011', ensureEmp011Database],
    ['EMP-012', ensureEmp012Database],
    ['EMP-013', ensureEmp013Database],
    ['EMP-014', ensureEmp014Database],
    ['EMP-015', ensureEmp015Database],
    ['AUDIT_INTELLIGENCE', ensureAuditIntelligenceSchema],
    ['MGR2_RESEARCH_ORCHESTRATOR', ensureStrategicOrchestratorTables],
    ['MGR2_RESEARCH_CHECKPOINTS', ensureStrategyResearchCheckpointTables],
  ];

  const initialized: string[] = [];
  const failed: Array<{ module: string; error: string }> = [];

  for (const [moduleName, fn] of steps) {
    try {
      fn();
      initialized.push(moduleName);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failed.push({ module: moduleName, error: message });
      console.error(`[SchemaBootstrap] Failed to initialize ${moduleName}:`, message);
    }
  }

  return { initialized, failed };
}
