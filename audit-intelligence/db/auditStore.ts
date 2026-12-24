import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type {
  AuditEntityReport,
  AuditRunSummary,
  DependencyEdge,
  EngineeringReport,
  FileInspectionSummary,
  InstitutionalAuditSnapshot,
  RequirementItem,
  RootCauseFinding,
  SelfAuditReport,
} from '../types.ts';

import { db as mainInstitutionDb } from '../../server/db.ts';

function resolveLegacyAuditDbPath(): string {
  const dataDir = path.resolve(process.cwd(), 'data');
  return path.join(dataDir, 'institutional_audit_intelligence.db');
}

export const LEGACY_AUDIT_DB_PATH = resolveLegacyAuditDbPath();
export const AUDIT_DB_PATH = mainInstitutionDb.name || path.resolve(process.cwd(), 'data', 'supreme_gold_ai.db');

const AUDIT_INTEL_TABLES = [
  'audit_runs',
  'audit_file_cache',
  'audit_entity_snapshots',
  'audit_requirements',
  'audit_engineering_reports',
  'audit_root_causes',
  'audit_dependency_edges',
  'audit_protection_baseline',
] as const;

let _schemaReady = false;
let _legacyMigrationAttempted = false;

export function getAuditDb(): Database.Database {
  if (!_schemaReady) {
    initAuditSchema(mainInstitutionDb);
    _schemaReady = true;
  }
  if (!_legacyMigrationAttempted) {
    _legacyMigrationAttempted = true;
    migrateLegacyAuditIntelligenceIfPresent(mainInstitutionDb);
  }
  return mainInstitutionDb;
}

export function ensureAuditIntelligenceSchema(): void {
  getAuditDb();
}

export function migrateLegacyAuditIntelligenceIfPresent(
  targetDb: Database.Database = mainInstitutionDb,
  legacyPath: string = LEGACY_AUDIT_DB_PATH
): { migrated: boolean; rowsCopied: number; legacyPreserved: boolean } {
  if (process.env.VITEST === 'true' && legacyPath === LEGACY_AUDIT_DB_PATH) {
    return { migrated: false, rowsCopied: 0, legacyPreserved: true };
  }
  if (!fs.existsSync(legacyPath) || path.resolve(legacyPath) === path.resolve(AUDIT_DB_PATH)) {
    return { migrated: false, rowsCopied: 0, legacyPreserved: true };
  }

  let legacyDb: Database.Database | null = null;
  let rowsCopied = 0;
  try {
    initAuditSchema(targetDb);
    legacyDb = new Database(legacyPath, { readonly: true, fileMustExist: true });
    const legacyTables = new Set(
      (legacyDb.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map(
        (r) => r.name
      )
    );

    const copyTx = targetDb.transaction(() => {
      for (const table of AUDIT_INTEL_TABLES) {
        if (!legacyTables.has(table)) continue;
        const rows = legacyDb!.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>;
        if (rows.length === 0) continue;
        const targetCols = new Set(
          (targetDb.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name)
        );
        const cols = Object.keys(rows[0]).filter((c) => targetCols.has(c));
        if (cols.length === 0) continue;
        const quoted = cols.map((c) => `"${c}"`).join(', ');
        const placeholders = cols.map(() => '?').join(', ');
        const stmt = targetDb.prepare(`INSERT OR IGNORE INTO "${table}" (${quoted}) VALUES (${placeholders})`);
        for (const row of rows) {
          const info = stmt.run(...cols.map((c) => (row[c] === undefined ? null : row[c])));
          rowsCopied += info.changes;
        }
      }
    });
    copyTx();
    if (rowsCopied > 0) {
      console.log(`[AuditStore] Safely migrated ${rowsCopied} legacy rows into unified DB (legacy file preserved).`);
    }
    return { migrated: rowsCopied > 0, rowsCopied, legacyPreserved: true };
  } catch (err) {
    console.warn(
      '[AuditStore] Legacy audit intelligence migration warning:',
      err instanceof Error ? err.message : err
    );
    return { migrated: false, rowsCopied, legacyPreserved: true };
  } finally {
    if (legacyDb) {
      try {
        legacyDb.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

export function closeAuditDb(): void {
  // Unified main database lifecycle is managed by server/db.ts; reset readiness flag safely.
  _schemaReady = false;
}

function initAuditSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_runs (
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

    CREATE TABLE IF NOT EXISTS audit_file_cache (
      file_path TEXT PRIMARY KEY,
      mtime_ms REAL NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      inspection_json TEXT NOT NULL,
      last_scanned_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_entity_snapshots (
      entity_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      tier TEXT NOT NULL,
      overall_status TEXT NOT NULL,
      readiness_pct REAL,
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_requirements (
      canonical_key TEXT PRIMARY KEY,
      task_id TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      primary_entity_id TEXT NOT NULL,
      priority TEXT NOT NULL,
      status TEXT NOT NULL,
      registry_state TEXT NOT NULL,
      first_discovered_at TEXT NOT NULL,
      last_verified_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_engineering_reports (
      report_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      full_path TEXT NOT NULL,
      priority TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      discovered_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_root_causes (
      finding_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      severity TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      discovered_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_dependency_edges (
      edge_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      from_id TEXT NOT NULL,
      to_id TEXT NOT NULL,
      relation TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_protection_baseline (
      file_path TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL,
      captured_at TEXT NOT NULL
    );
  `);
}

export function getCachedFileInspection(filePath: string, mtimeMs: number, sizeBytes: number): FileInspectionSummary | null {
  const db = getAuditDb();
  const row = db
    .prepare(`SELECT mtime_ms, size_bytes, inspection_json FROM audit_file_cache WHERE file_path = ?`)
    .get(filePath) as { mtime_ms: number; size_bytes: number; inspection_json: string } | undefined;
  if (!row) return null;
  if (Math.abs(row.mtime_ms - mtimeMs) > 0.5 || row.size_bytes !== sizeBytes) return null;
  try {
    const parsed = JSON.parse(row.inspection_json) as FileInspectionSummary;
    return { ...parsed, fromCache: true };
  } catch {
    return null;
  }
}

export function saveFileInspectionCache(summary: FileInspectionSummary): void {
  const db = getAuditDb();
  db.prepare(
    `INSERT INTO audit_file_cache (file_path, mtime_ms, size_bytes, sha256, inspection_json, last_scanned_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(file_path) DO UPDATE SET
       mtime_ms = excluded.mtime_ms,
       size_bytes = excluded.size_bytes,
       sha256 = excluded.sha256,
       inspection_json = excluded.inspection_json,
       last_scanned_at = excluded.last_scanned_at`
  ).run(
    summary.path,
    summary.mtimeMs,
    summary.sizeBytes,
    summary.sha256 || '',
    JSON.stringify({ ...summary, fromCache: false }),
    summary.lastScannedAt
  );
}

export function verifyOrInitializeProtectionBaseline(
  protectedFileHashes: Array<{ path: string; sha256: string }>,
  checkedAt: string
): {
  status: 'VERIFIED_INTACT' | 'BASELINE_INITIALIZED' | 'CHANGES_DETECTED';
  protectedFilesChecked: number;
  changedFiles: string[];
  checkedAt: string;
} {
  const db = getAuditDb();
  const existingRows = db
    .prepare(`SELECT file_path, sha256 FROM audit_protection_baseline`)
    .all() as Array<{ file_path: string; sha256: string }>;

  if (existingRows.length === 0) {
    const ins = db.prepare(
      `INSERT OR REPLACE INTO audit_protection_baseline (file_path, sha256, captured_at) VALUES (?, ?, ?)`
    );
    db.transaction(() => {
      for (const item of protectedFileHashes) {
        ins.run(item.path, item.sha256, checkedAt);
      }
    })();
    return {
      status: 'BASELINE_INITIALIZED',
      protectedFilesChecked: protectedFileHashes.length,
      changedFiles: [],
      checkedAt,
    };
  }

  const baselineMap = new Map(existingRows.map((r) => [r.file_path, r.sha256]));
  const changedFiles: string[] = [];
  for (const item of protectedFileHashes) {
    const expected = baselineMap.get(item.path);
    if (!expected) {
      changedFiles.push(`${item.path} (NEW_FILE_NOT_IN_BASELINE)`);
    } else if (expected !== item.sha256) {
      changedFiles.push(item.path);
    }
  }
  return {
    status: changedFiles.length === 0 ? 'VERIFIED_INTACT' : 'CHANGES_DETECTED',
    protectedFilesChecked: protectedFileHashes.length,
    changedFiles,
    checkedAt,
  };
}

export function persistAuditSnapshot(snapshot: InstitutionalAuditSnapshot): InstitutionalAuditSnapshot {
  const db = getAuditDb();
  const now = snapshot.run.completedAt;

  // Preserve persistent Task IDs and first_discovered_at across re-scans
  const existingReqs = db
    .prepare(`SELECT canonical_key, task_id, first_discovered_at, category, status FROM audit_requirements`)
    .all() as Array<{
    canonical_key: string;
    task_id: string;
    first_discovered_at: string;
    category: string;
    status: string;
  }>;
  const reqMap = new Map(existingReqs.map((r) => [r.canonical_key, r]));
  let nextSeq = existingReqs.length + 1;

  const mergedRequirements: RequirementItem[] = snapshot.requirements.map((req) => {
    const prev = reqMap.get(req.canonicalKey);
    const taskId = prev ? prev.task_id : `AUD-TSK-${String(nextSeq++).padStart(4, '0')}`;
    const firstDiscoveredAt = prev ? prev.first_discovered_at : req.firstDiscoveredAt;
    const isNotRequired = req.registryState === 'NOT_REQUIRED';
    const isRegression = req.status === 'FAILED' || req.status === 'MISSING' || req.status === 'BLOCKED';
    const isNowResolved =
      !isNotRequired &&
      req.category === 'E_COMPLETED_VERIFIED' &&
      (req.status === 'VERIFIED' || req.status === 'CONNECTED' || req.status === 'FUNCTIONAL' || req.status === 'PRESENT');
    const prevRecord = existingReqs.find((r) => r.canonical_key === req.canonicalKey);
    const wasResolved =
      prevRecord &&
      (db
        .prepare(`SELECT registry_state FROM audit_requirements WHERE canonical_key = ?`)
        .get(req.canonicalKey) as { registry_state: string } | undefined)?.registry_state === 'RESOLVED_VERIFIED';

    const registryState: RequirementItem['registryState'] = isNotRequired
      ? 'NOT_REQUIRED'
      : isNowResolved || (wasResolved && !isRegression)
        ? 'RESOLVED_VERIFIED'
        : req.category === 'F_BLOCKED_UNKNOWN'
          ? 'BLOCKED'
          : prev
            ? 'STILL_OPEN'
            : 'OPEN';

    return {
      ...req,
      taskId,
      firstDiscoveredAt,
      lastVerifiedAt: now,
      registryState,
    };
  });

  // Also keep previously discovered items that disappeared from the scan honestly marked?
  // Only mark RESOLVED_VERIFIED if explicitly re-verified as completed; if absent without verification, preserve as OPEN/UNKNOWN.
  const seenKeys = new Set(mergedRequirements.map((r) => r.canonicalKey));

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO audit_runs (
        run_id, mode, started_at, completed_at, duration_ms,
        summary_json, self_audit_json, protection_json, unaccessible_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      snapshot.run.runId,
      snapshot.run.mode,
      snapshot.run.startedAt,
      snapshot.run.completedAt,
      snapshot.run.durationMs,
      JSON.stringify(snapshot.run),
      JSON.stringify(snapshot.selfAudit),
      JSON.stringify(snapshot.protectionIntegrity),
      JSON.stringify(snapshot.unaccessibleSystems)
    );

    const upsertEntity = db.prepare(
      `INSERT INTO audit_entity_snapshots (entity_id, run_id, tier, overall_status, readiness_pct, payload_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(entity_id) DO UPDATE SET
         run_id = excluded.run_id,
         tier = excluded.tier,
         overall_status = excluded.overall_status,
         readiness_pct = excluded.readiness_pct,
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`
    );
    for (const entity of snapshot.entities) {
      upsertEntity.run(
        entity.entityId,
        snapshot.run.runId,
        entity.tier,
        entity.overallStatus,
        entity.readiness.scorePct,
        JSON.stringify(entity),
        now
      );
    }

    const upsertReq = db.prepare(
      `INSERT INTO audit_requirements (
        canonical_key, task_id, category, primary_entity_id, priority, status,
        registry_state, first_discovered_at, last_verified_at, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(canonical_key) DO UPDATE SET
        category = excluded.category,
        primary_entity_id = excluded.primary_entity_id,
        priority = excluded.priority,
        status = excluded.status,
        registry_state = excluded.registry_state,
        last_verified_at = excluded.last_verified_at,
        payload_json = excluded.payload_json`
    );
    for (const req of mergedRequirements) {
      upsertReq.run(
        req.canonicalKey,
        req.taskId,
        req.category,
        req.primaryEntityId,
        req.priority,
        req.status,
        req.registryState,
        req.firstDiscoveredAt,
        req.lastVerifiedAt,
        JSON.stringify(req)
      );
    }

    // Reconcile historical requirements not emitted in current scan without assuming completion
    const allStoredReqs = db
      .prepare(`SELECT canonical_key, payload_json FROM audit_requirements`)
      .all() as Array<{ canonical_key: string; payload_json: string }>;
    for (const row of allStoredReqs) {
      if (!seenKeys.has(row.canonical_key)) {
        try {
          const parsed = JSON.parse(row.payload_json) as RequirementItem;
          if (parsed.registryState !== 'RESOLVED_VERIFIED' && parsed.registryState !== 'NOT_REQUIRED') {
            const updated: RequirementItem = {
              ...parsed,
              registryState: 'BLOCKED',
              lastVerifiedAt: now,
              lastVerificationResult: `لم يُعَد رصد هذا البند تلقائياً في الفحص (${snapshot.run.runId}) — لا يُعد مكتملاً حتى إعادة التحقق الصريح.`,
            };
            upsertReq.run(
              updated.canonicalKey,
              updated.taskId,
              updated.category,
              updated.primaryEntityId,
              updated.priority,
              updated.status,
              updated.registryState,
              updated.firstDiscoveredAt,
              updated.lastVerifiedAt,
              JSON.stringify(updated)
            );
          }
        } catch {
          // ignore malformed legacy row
        }
      }
    }

    db.prepare(`DELETE FROM audit_engineering_reports WHERE run_id = ?`).run(snapshot.run.runId);
    const insEng = db.prepare(
      `INSERT OR REPLACE INTO audit_engineering_reports (report_id, run_id, entity_id, full_path, priority, payload_json, discovered_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const rpt of snapshot.engineeringReports) {
      insEng.run(rpt.reportId, snapshot.run.runId, rpt.entityId, rpt.fullPath, rpt.priority, JSON.stringify(rpt), rpt.discoveredAt);
    }

    db.prepare(`DELETE FROM audit_root_causes WHERE run_id = ?`).run(snapshot.run.runId);
    const insRc = db.prepare(
      `INSERT OR REPLACE INTO audit_root_causes (finding_id, run_id, severity, payload_json, discovered_at)
       VALUES (?, ?, ?, ?, ?)`
    );
    for (const rc of snapshot.rootCauses) {
      insRc.run(rc.findingId, snapshot.run.runId, rc.severity, JSON.stringify(rc), rc.discoveredAt);
    }

    db.prepare(`DELETE FROM audit_dependency_edges WHERE run_id = ?`).run(snapshot.run.runId);
    const insEdge = db.prepare(
      `INSERT OR REPLACE INTO audit_dependency_edges (edge_id, run_id, from_id, to_id, relation, status, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const edge of snapshot.dependencyEdges) {
      insEdge.run(edge.id, snapshot.run.runId, edge.fromId, edge.toId, edge.relation, edge.status, JSON.stringify(edge));
    }
  });

  tx();
  return { ...snapshot, requirements: mergedRequirements };
}

export function loadLatestAuditSnapshot(): InstitutionalAuditSnapshot | null {
  const db = getAuditDb();
  const runRow = db
    .prepare(`SELECT * FROM audit_runs ORDER BY completed_at DESC LIMIT 1`)
    .get() as
    | {
        run_id: string;
        summary_json: string;
        self_audit_json: string;
        protection_json: string;
        unaccessible_json: string;
      }
    | undefined;
  if (!runRow) return null;

  const entities = (
    db.prepare(`SELECT payload_json FROM audit_entity_snapshots ORDER BY tier, entity_id`).all() as Array<{
      payload_json: string;
    }>
  ).map((r) => JSON.parse(r.payload_json) as AuditEntityReport);

  const requirements = (
    db.prepare(`SELECT payload_json FROM audit_requirements ORDER BY priority, task_id`).all() as Array<{
      payload_json: string;
    }>
  ).map((r) => JSON.parse(r.payload_json) as RequirementItem);

  const engineeringReports = (
    db
      .prepare(`SELECT payload_json FROM audit_engineering_reports WHERE run_id = ? ORDER BY priority, report_id`)
      .all(runRow.run_id) as Array<{ payload_json: string }>
  ).map((r) => JSON.parse(r.payload_json) as EngineeringReport);

  const rootCauses = (
    db
      .prepare(`SELECT payload_json FROM audit_root_causes WHERE run_id = ? ORDER BY severity, finding_id`)
      .all(runRow.run_id) as Array<{ payload_json: string }>
  ).map((r) => JSON.parse(r.payload_json) as RootCauseFinding);

  const dependencyEdges = (
    db
      .prepare(`SELECT payload_json FROM audit_dependency_edges WHERE run_id = ?`)
      .all(runRow.run_id) as Array<{ payload_json: string }>
  ).map((r) => JSON.parse(r.payload_json) as DependencyEdge);

  return {
    run: JSON.parse(runRow.summary_json) as AuditRunSummary,
    entities,
    requirements,
    engineeringReports,
    rootCauses,
    dependencyEdges,
    selfAudit: JSON.parse(runRow.self_audit_json) as SelfAuditReport,
    unaccessibleSystems: JSON.parse(runRow.unaccessible_json) as Array<{ target: string; reasonAr: string }>,
    protectionIntegrity: JSON.parse(runRow.protection_json) as InstitutionalAuditSnapshot['protectionIntegrity'],
  };
}

export function listAuditRunHistory(limit = 25): AuditRunSummary[] {
  const db = getAuditDb();
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  return (
    db
      .prepare(`SELECT summary_json FROM audit_runs ORDER BY completed_at DESC LIMIT ?`)
      .all(safeLimit) as Array<{ summary_json: string }>
  ).map((r) => JSON.parse(r.summary_json) as AuditRunSummary);
}
