import { db } from '../../../server/db.ts';
import type { Emp004IndicatorRecord, Emp004IndicatorStatus } from '../types/contracts.ts';

export function listEmp004Indicators(): Emp004IndicatorRecord[] {
  return db
    .prepare(`SELECT * FROM emp004_indicators ORDER BY category ASC, indicator_id ASC`)
    .all() as Emp004IndicatorRecord[];
}

export function listEmp004Formulas() {
  return db
    .prepare(`SELECT * FROM emp004_formula_registry ORDER BY category ASC, formula_id ASC`)
    .all();
}

/** Strict governance: EMP-004 cannot promote an indicator to VALIDATED independently */
export function updateEmp004IndicatorStatus(
  indicatorId: string,
  newStatus: Emp004IndicatorStatus,
  evidence: string,
  actorId: string,
  actorRole: string
): Emp004IndicatorRecord {
  const existing = db
    .prepare(`SELECT * FROM emp004_indicators WHERE indicator_id = ?`)
    .get(indicatorId) as Emp004IndicatorRecord | undefined;
  if (!existing) {
    throw new Error(`المؤشر ${indicatorId} غير مسجل.`);
  }

  if (newStatus === 'VALIDATED' && !['AUDITOR', 'SUPER ADMIN'].includes(actorRole)) {
    throw new Error('ERR_SELF_APPROVAL_FORBIDDEN: الترقية إلى VALIDATED مقصورة على المدقق المستقل MGR-004 (AUDITOR).');
  }

  const now = new Date().toISOString();
  const hist = JSON.parse(existing.revision_history_json || '[]') as Array<Record<string, unknown>>;
  hist.push({
    from: existing.validation_status,
    to: newStatus,
    actorId,
    actorRole,
    evidence,
    at: now,
  });

  db.prepare(
    `UPDATE emp004_indicators
     SET validation_status = ?, test_evidence = ?, revision_history_json = ?, updated_at = ?
     WHERE indicator_id = ?`
  ).run(newStatus, evidence, JSON.stringify(hist), now, indicatorId);

  return db
    .prepare(`SELECT * FROM emp004_indicators WHERE indicator_id = ?`)
    .get(indicatorId) as Emp004IndicatorRecord;
}
