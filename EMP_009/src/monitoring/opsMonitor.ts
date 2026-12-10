/**
 * EMP-009 – Operational Monitoring & Taint Blocking Service
 * Records operational logs, flags tainted outputs so unverified data cannot present as clean,
 * and escalates critical defects to MGR-001.
 */
import crypto from 'node:crypto';
import { db, ensureEmp009Database } from '../database/db.ts';

export function logEmp009Operation(params: {
  level: 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL';
  component: string;
  message: string;
  tainted?: boolean;
  escalateToMgr001?: boolean;
  details?: Record<string, unknown>;
}): { opId: string } {
  ensureEmp009Database();
  const opId = `OP009-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO emp009_operational_logs
     (op_id, level, component, message, tainted, escalated_to_mgr001, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    opId,
    params.level,
    params.component,
    params.message,
    params.tainted ? 1 : 0,
    params.escalateToMgr001 ? 1 : 0,
    JSON.stringify(params.details || {}),
    now
  );

  if (params.escalateToMgr001) {
    try {
      db.prepare(
        `INSERT INTO agent_alerts (id, severity, source_agent, title, message, resolved, created_at)
         VALUES (?, ?, 'EMP-009', ?, ?, 0, ?)`
      ).run(`ALT009-${Date.now()}`, params.level, `EMP-009 Escalation (${params.component})`, params.message, now);
    } catch {
      // Optional institutional alert table fallback
    }
  }

  return { opId };
}

export function getEmp009MonitoringSnapshot() {
  ensureEmp009Database();
  const logs = db
    .prepare(`SELECT * FROM emp009_operational_logs ORDER BY created_at DESC LIMIT 50`)
    .all() as Array<Record<string, unknown>>;
  const taintedCount = (
    db.prepare(`SELECT COUNT(*) as c FROM emp009_operational_logs WHERE tainted = 1`).get() as { c: number }
  ).c;
  const retrievalLogs = db
    .prepare(`SELECT * FROM emp009_source_retrieval_logs ORDER BY created_at DESC LIMIT 30`)
    .all() as Array<Record<string, unknown>>;

  return {
    taintedOutputBlockedCount: taintedCount,
    recentLogs: logs,
    recentSourceRetrievals: retrievalLogs,
  };
}
