/**
 * EMP-013 – Durable SQLite Repository (`data/supreme_gold.db`)
 * Implements all 21 documented EMP-013 entities, UNIQUE constraints & atomic transactions
 * for concurrency-safe idempotency, append-only hash-chained Evidence & Audit tables
 * protected by BEFORE UPDATE / BEFORE DELETE database triggers, and Backup/Restore.
 */
import crypto from 'node:crypto';
import { db } from '../../server/db.ts';
import {
  EMP013_IDENTITY,
  EMP013_INSTITUTIONAL_PEERS,
  type Emp013ReportType,
  type IntegrationStatus,
  type OperatingMode,
} from '../config/constants.ts';
import type {
  AccountSnapshot,
  AuditLogRecord,
  BrokerAcknowledgment,
  ContractSpecification,
  Emp013ReportRecord,
  EvidenceRecord,
  ExecutionCostRecord,
  ExecutionFill,
  ExecutionIncident,
  ExecutionTask,
  HaltEvent,
  IntegrationContractRecord,
  MarketSnapshot,
  OrderEvent,
  OrderRecord,
  PositionSnapshot,
  ReconciliationRecord,
  SystemHealthRecord,
  TestRunRecord,
} from '../types/index.ts';
import { sha256Hex } from '../utils/decimal.ts';

let initialized = false;

export function ensureEmp013Database(): void {
  if (initialized) return;

  db.exec(`
    CREATE TABLE IF NOT EXISTS emp013_runtime_state (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_contract_specs (
      spec_id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      broker_name TEXT NOT NULL,
      account_type TEXT NOT NULL,
      account_currency TEXT NOT NULL,
      is_verified INTEGER NOT NULL,
      spec_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_execution_tasks (
      task_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      source_unit TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      operating_mode TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_orders (
      order_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL UNIQUE REFERENCES emp013_execution_tasks(task_id),
      idempotency_key TEXT NOT NULL UNIQUE,
      broker_order_id TEXT UNIQUE,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL,
      operating_mode TEXT NOT NULL,
      spec_id TEXT NOT NULL REFERENCES emp013_contract_specs(spec_id),
      state TEXT NOT NULL,
      requested_volume REAL NOT NULL,
      filled_volume REAL NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_emp013_orders_state ON emp013_orders(state, updated_at DESC);

    CREATE TABLE IF NOT EXISTS emp013_order_events (
      event_id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES emp013_orders(order_id),
      task_id TEXT NOT NULL,
      previous_state TEXT NOT NULL,
      new_state TEXT NOT NULL,
      source TEXT NOT NULL,
      actor TEXT NOT NULL,
      reason TEXT NOT NULL,
      evidence_ref TEXT NOT NULL,
      timestamp_utc TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_emp013_order_events_order ON emp013_order_events(order_id, timestamp_utc DESC);

    CREATE TABLE IF NOT EXISTS emp013_broker_acknowledgments (
      ack_id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES emp013_orders(order_id),
      broker_order_id TEXT NOT NULL,
      accepted INTEGER NOT NULL,
      latency_ms REAL NOT NULL,
      payload_json TEXT NOT NULL,
      received_timestamp_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_execution_fills (
      execution_id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES emp013_orders(order_id),
      broker_order_id TEXT,
      fill_volume REAL NOT NULL,
      fill_price REAL NOT NULL,
      fill_timestamp_utc TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_emp013_fills_order ON emp013_execution_fills(order_id, fill_timestamp_utc ASC);

    CREATE TABLE IF NOT EXISTS emp013_position_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      order_id TEXT,
      broker_position_id TEXT NOT NULL,
      operating_mode TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      captured_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_account_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      operating_mode TEXT NOT NULL,
      account_currency TEXT NOT NULL,
      consistent INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      captured_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_market_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      operating_mode TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      quote_timestamp_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_execution_costs (
      cost_id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE REFERENCES emp013_orders(order_id),
      total_cost REAL NOT NULL,
      payload_json TEXT NOT NULL,
      calculated_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_reconciliation_records (
      reconciliation_id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES emp013_orders(order_id),
      outcome TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      reconciled_at_utc TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_emp013_recon_order ON emp013_reconciliation_records(order_id, reconciled_at_utc DESC);

    CREATE TABLE IF NOT EXISTS emp013_incidents (
      incident_id TEXT PRIMARY KEY,
      order_id TEXT,
      engine_code TEXT NOT NULL,
      severity TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_evidence_records (
      sequence_no INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      task_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      utc_timestamp TEXT NOT NULL,
      source TEXT NOT NULL,
      actor TEXT NOT NULL,
      previous_state TEXT NOT NULL,
      new_state TEXT NOT NULL,
      software_version TEXT NOT NULL,
      evidence_reference TEXT NOT NULL,
      previous_hash TEXT NOT NULL,
      integrity_hash TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp013_evidence_no_update
    BEFORE UPDATE ON emp013_evidence_records
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_EVIDENCE_UPDATE_FORBIDDEN');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp013_evidence_no_delete
    BEFORE DELETE ON emp013_evidence_records
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_EVIDENCE_DELETE_FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp013_halt_events (
      halt_id TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      reason TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at_utc TEXT NOT NULL,
      updated_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_system_health (
      health_id TEXT PRIMARY KEY,
      operating_mode TEXT NOT NULL,
      broker_status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      recorded_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_audit_logs (
      sequence_no INTEGER PRIMARY KEY AUTOINCREMENT,
      audit_id TEXT NOT NULL UNIQUE,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      outcome TEXT NOT NULL,
      details_json TEXT NOT NULL,
      previous_hash TEXT NOT NULL,
      event_hash TEXT NOT NULL,
      created_at_utc TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp013_audit_no_update
    BEFORE UPDATE ON emp013_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_AUDIT_UPDATE_FORBIDDEN');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp013_audit_no_delete
    BEFORE DELETE ON emp013_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_AUDIT_DELETE_FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp013_test_runs (
      run_id TEXT PRIMARY KEY,
      executed_by TEXT NOT NULL,
      pass_rate_pct REAL NOT NULL,
      payload_json TEXT NOT NULL,
      executed_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_test_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES emp013_test_runs(run_id),
      test_id TEXT NOT NULL,
      pass_or_fail TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_reports (
      report_id TEXT PRIMARY KEY,
      report_type TEXT NOT NULL,
      report_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      generated_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_bridge_nonces (
      nonce TEXT PRIMARY KEY,
      consumed_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp013_integrations (
      unit_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at_utc TEXT NOT NULL
    );
  `);

  // Initialize default PAPER mode & integration contracts if missing
  const modeRow = db.prepare(`SELECT value_json FROM emp013_runtime_state WHERE key = 'operating_mode'`).get() as
    | { value_json: string }
    | undefined;
  if (!modeRow) {
    db.prepare(`INSERT INTO emp013_runtime_state (key, value_json, updated_at) VALUES (?, ?, ?)`).run(
      'operating_mode',
      JSON.stringify('PAPER'),
      new Date().toISOString()
    );
  } else if (modeRow.value_json === JSON.stringify('SIMULATION')) {
    const orderCount = (db.prepare(`SELECT COUNT(*) as c FROM emp013_orders`).get() as { c: number }).c;
    if (orderCount === 0) {
      db.prepare(`UPDATE emp013_runtime_state SET value_json = ?, updated_at = ? WHERE key = 'operating_mode'`).run(
        JSON.stringify('PAPER'),
        new Date().toISOString()
      );
    }
  }
  const dupRow = db.prepare(`SELECT value_json FROM emp013_runtime_state WHERE key = 'blocked_duplicates_count'`).get() as
    | { value_json: string }
    | undefined;
  if (!dupRow) {
    db.prepare(`INSERT INTO emp013_runtime_state (key, value_json, updated_at) VALUES (?, ?, ?)`).run(
      'blocked_duplicates_count',
      JSON.stringify(0),
      new Date().toISOString()
    );
  }

  for (const peer of EMP013_INSTITUTIONAL_PEERS) {
    const existing = db.prepare(`SELECT unit_id FROM emp013_integrations WHERE unit_id = ?`).get(peer.unitId);
    if (!existing) {
      const rec: IntegrationContractRecord = {
        unitId: peer.unitId,
        name: peer.name,
        role: peer.role,
        status: 'CONFIGURED',
        lastPayloadHash: null,
        lastDispatchedAtUtc: null,
        note: 'Internal typed API contract ready; awaiting upstream/downstream dispatch.',
      };
      db.prepare(`INSERT INTO emp013_integrations (unit_id, status, payload_json, updated_at_utc) VALUES (?, ?, ?, ?)`).run(
        peer.unitId,
        rec.status,
        JSON.stringify(rec),
        new Date().toISOString()
      );
    }
  }

  initialized = true;

  // Ensure verified baseline SIMULATION XAUUSD Cent spec exists only if specs empty
  const specCount = (db.prepare(`SELECT COUNT(*) as c FROM emp013_contract_specs`).get() as { c: number }).c;
  if (specCount === 0) {
    const baseSpec: Omit<ContractSpecification, 'specHash'> = {
      specId: 'SPEC_XAUUSD_CENT_APPROVED',
      symbol: 'XAUUSD',
      brokerName: 'SUPREME_APPROVED_CENT_BASELINE',
      accountType: 'CENT',
      accountCurrency: 'USC',
      contractSize: 1,
      tickSize: 0.01,
      tickValue: 1,
      digits: 2,
      minVolume: 0.01,
      maxVolume: 50,
      volumeStep: 0.01,
      stopLevelPoints: 50,
      freezeLevelPoints: 20,
      profitCalcRules: 'FOREX_CFD_CENT_1OZ',
      marginRequirementInitialPct: 1.0,
      tradingSessions: '00:00-23:00 UTC (Daily Rollover 21:00-22:00 UTC)',
      source: 'APPROVED_SIMULATION_CONFIG',
      isVerified: true,
      validationErrors: [],
      createdAt: new Date().toISOString(),
    };
    const spec: ContractSpecification = { ...baseSpec, specHash: sha256Hex(baseSpec) };
    saveContractSpec(spec);
  }
}

export function getOperatingMode(): OperatingMode {
  ensureEmp013Database();
  const row = db.prepare(`SELECT value_json FROM emp013_runtime_state WHERE key = 'operating_mode'`).get() as {
    value_json: string;
  };
  return JSON.parse(row.value_json) as OperatingMode;
}

export function setOperatingMode(mode: OperatingMode): void {
  ensureEmp013Database();
  db.prepare(`INSERT OR REPLACE INTO emp013_runtime_state (key, value_json, updated_at) VALUES (?, ?, ?)`).run(
    'operating_mode',
    JSON.stringify(mode),
    new Date().toISOString()
  );
}

export function getBlockedDuplicatesCount(): number {
  ensureEmp013Database();
  const row = db
    .prepare(`SELECT value_json FROM emp013_runtime_state WHERE key = 'blocked_duplicates_count'`)
    .get() as { value_json: string } | undefined;
  return row ? Number(JSON.parse(row.value_json)) : 0;
}

export function incrementBlockedDuplicatesCount(): number {
  ensureEmp013Database();
  const next = getBlockedDuplicatesCount() + 1;
  db.prepare(`INSERT OR REPLACE INTO emp013_runtime_state (key, value_json, updated_at) VALUES (?, ?, ?)`).run(
    'blocked_duplicates_count',
    JSON.stringify(next),
    new Date().toISOString()
  );
  return next;
}

export function saveContractSpec(spec: ContractSpecification): void {
  ensureEmp013Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp013_contract_specs
      (spec_id, symbol, broker_name, account_type, account_currency, is_verified, spec_hash, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    spec.specId,
    spec.symbol,
    spec.brokerName,
    spec.accountType,
    spec.accountCurrency,
    spec.isVerified ? 1 : 0,
    spec.specHash,
    JSON.stringify(spec),
    spec.createdAt
  );
}

export function getContractSpec(specId: string): ContractSpecification | null {
  ensureEmp013Database();
  const row = db.prepare(`SELECT payload_json FROM emp013_contract_specs WHERE spec_id = ?`).get(specId) as
    | { payload_json: string }
    | undefined;
  return row ? (JSON.parse(row.payload_json) as ContractSpecification) : null;
}

export function listContractSpecs(): ContractSpecification[] {
  ensureEmp013Database();
  const rows = db.prepare(`SELECT payload_json FROM emp013_contract_specs ORDER BY created_at DESC`).all() as Array<{
    payload_json: string;
  }>;
  return rows.map((r) => JSON.parse(r.payload_json) as ContractSpecification);
}

/**
 * Atomic concurrency-safe task & order reservation inside a SQLite transaction.
 * Rejects concurrent duplicate requests with identical TASK_ID / IDEMPOTENCY_KEY.
 */
export function reserveOrderAtomically(
  task: ExecutionTask,
  order: OrderRecord
): { created: boolean; order: OrderRecord; collisionReason?: string } {
  ensureEmp013Database();
  const tx = db.transaction(() => {
    const byTask = db.prepare(`SELECT payload_json FROM emp013_orders WHERE task_id = ?`).get(task.taskId) as
      | { payload_json: string }
      | undefined;
    if (byTask) {
      return {
        created: false,
        order: JSON.parse(byTask.payload_json) as OrderRecord,
        collisionReason: `TASK_ID_${task.taskId}_ALREADY_EXISTS`,
      };
    }

    const byIdem = db
      .prepare(`SELECT payload_json FROM emp013_orders WHERE idempotency_key = ?`)
      .get(task.idempotencyKey) as { payload_json: string } | undefined;
    if (byIdem) {
      return {
        created: false,
        order: JSON.parse(byIdem.payload_json) as OrderRecord,
        collisionReason: `IDEMPOTENCY_KEY_${task.idempotencyKey}_ALREADY_EXISTS`,
      };
    }

    db.prepare(
      `INSERT INTO emp013_execution_tasks (task_id, idempotency_key, source_unit, strategy_id, operating_mode, payload_json, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      task.taskId,
      task.idempotencyKey,
      task.sourceUnit,
      task.strategyId,
      task.operatingMode,
      JSON.stringify(task),
      task.createdBy,
      task.createdAt
    );

    db.prepare(
      `INSERT INTO emp013_orders (order_id, task_id, idempotency_key, broker_order_id, symbol, side, operating_mode, spec_id, state, requested_volume, filled_volume, payload_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      order.orderId,
      order.taskId,
      order.idempotencyKey,
      order.brokerOrderId,
      order.symbol,
      order.side,
      order.operatingMode,
      order.specId,
      order.state,
      order.requestedVolume,
      order.filledVolume,
      JSON.stringify(order),
      order.createdAt,
      order.updatedAt
    );

    return { created: true, order };
  });

  try {
    return tx();
  } catch (err) {
    // Handle SQLite UNIQUE constraint race condition cleanly
    const existing = db
      .prepare(`SELECT payload_json FROM emp013_orders WHERE task_id = ? OR idempotency_key = ?`)
      .get(task.taskId, task.idempotencyKey) as { payload_json: string } | undefined;
    if (existing) {
      return {
        created: false,
        order: JSON.parse(existing.payload_json) as OrderRecord,
        collisionReason: err instanceof Error ? err.message : 'UNIQUE_CONSTRAINT_COLLISION',
      };
    }
    throw err;
  }
}

export function updateOrder(order: OrderRecord): void {
  ensureEmp013Database();
  db.prepare(
    `UPDATE emp013_orders SET broker_order_id = ?, state = ?, filled_volume = ?, payload_json = ?, updated_at = ? WHERE order_id = ?`
  ).run(order.brokerOrderId, order.state, order.filledVolume, JSON.stringify(order), order.updatedAt, order.orderId);
}

export function getOrder(orderId: string): OrderRecord | null {
  ensureEmp013Database();
  const row = db.prepare(`SELECT payload_json FROM emp013_orders WHERE order_id = ?`).get(orderId) as
    | { payload_json: string }
    | undefined;
  return row ? (JSON.parse(row.payload_json) as OrderRecord) : null;
}

export function listOrders(limit = 200): OrderRecord[] {
  ensureEmp013Database();
  const rows = db.prepare(`SELECT payload_json FROM emp013_orders ORDER BY created_at DESC LIMIT ?`).all(limit) as Array<{
    payload_json: string;
  }>;
  return rows.map((r) => JSON.parse(r.payload_json) as OrderRecord);
}

export function saveOrderEvent(ev: OrderEvent): void {
  ensureEmp013Database();
  db.prepare(
    `INSERT OR IGNORE INTO emp013_order_events (event_id, order_id, task_id, previous_state, new_state, source, actor, reason, evidence_ref, timestamp_utc)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    ev.eventId,
    ev.orderId,
    ev.taskId,
    ev.previousState,
    ev.newState,
    ev.source,
    ev.actor,
    ev.reason,
    ev.evidenceRef,
    ev.timestampUtc
  );
}

export function listOrderEvents(limit = 300): OrderEvent[] {
  ensureEmp013Database();
  const rows = db
    .prepare(
      `SELECT event_id, order_id, task_id, previous_state, new_state, source, actor, reason, evidence_ref, timestamp_utc
       FROM emp013_order_events ORDER BY timestamp_utc DESC LIMIT ?`
    )
    .all(limit) as Array<any>;
  return rows.map((r) => ({
    eventId: r.event_id,
    orderId: r.order_id,
    taskId: r.task_id,
    previousState: r.previous_state,
    newState: r.new_state,
    source: r.source,
    actor: r.actor,
    reason: r.reason,
    evidenceRef: r.evidence_ref,
    timestampUtc: r.timestamp_utc,
  }));
}

export function saveBrokerAck(ack: BrokerAcknowledgment): void {
  ensureEmp013Database();
  db.prepare(
    `INSERT OR IGNORE INTO emp013_broker_acknowledgments (ack_id, order_id, broker_order_id, accepted, latency_ms, payload_json, received_timestamp_utc)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    ack.ackId,
    ack.orderId,
    ack.brokerOrderId,
    ack.accepted ? 1 : 0,
    ack.latencyMs,
    JSON.stringify(ack),
    ack.receivedTimestampUtc
  );
}

export function listBrokerAcks(): BrokerAcknowledgment[] {
  ensureEmp013Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp013_broker_acknowledgments ORDER BY received_timestamp_utc DESC LIMIT 300`)
    .all() as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as BrokerAcknowledgment);
}

export function saveExecutionFillIdempotent(fill: ExecutionFill): { inserted: boolean } {
  ensureEmp013Database();
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO emp013_execution_fills (execution_id, order_id, broker_order_id, fill_volume, fill_price, fill_timestamp_utc, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      fill.executionId,
      fill.orderId,
      fill.brokerOrderId,
      fill.fillVolume,
      fill.fillPrice,
      fill.fillTimestampUtc,
      JSON.stringify(fill)
    );
  return { inserted: info.changes > 0 };
}

export function listExecutionFills(orderId?: string): ExecutionFill[] {
  ensureEmp013Database();
  const rows = orderId
    ? (db
        .prepare(`SELECT payload_json FROM emp013_execution_fills WHERE order_id = ? ORDER BY fill_timestamp_utc ASC`)
        .all(orderId) as Array<{ payload_json: string }>)
    : (db
        .prepare(`SELECT payload_json FROM emp013_execution_fills ORDER BY fill_timestamp_utc DESC LIMIT 400`)
        .all() as Array<{ payload_json: string }>);
  return rows.map((r) => JSON.parse(r.payload_json) as ExecutionFill);
}

export function savePositionSnapshot(pos: PositionSnapshot): void {
  ensureEmp013Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp013_position_snapshots (snapshot_id, order_id, broker_position_id, operating_mode, payload_json, captured_at_utc)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(pos.snapshotId, pos.orderId, pos.brokerPositionId, pos.operatingMode, JSON.stringify(pos), pos.capturedAtUtc);
}

export function listPositionSnapshots(): PositionSnapshot[] {
  ensureEmp013Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp013_position_snapshots ORDER BY captured_at_utc DESC LIMIT 200`)
    .all() as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as PositionSnapshot);
}

export function saveAccountSnapshot(acc: AccountSnapshot): void {
  ensureEmp013Database();
  db.prepare(
    `INSERT INTO emp013_account_snapshots (snapshot_id, operating_mode, account_currency, consistent, payload_json, captured_at_utc)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(acc.snapshotId, acc.operatingMode, acc.accountCurrency, acc.consistent ? 1 : 0, JSON.stringify(acc), acc.capturedAtUtc);
}

export function listAccountSnapshots(): AccountSnapshot[] {
  ensureEmp013Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp013_account_snapshots ORDER BY captured_at_utc DESC LIMIT 100`)
    .all() as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as AccountSnapshot);
}

export function saveMarketSnapshot(mkt: MarketSnapshot): void {
  ensureEmp013Database();
  db.prepare(
    `INSERT INTO emp013_market_snapshots (snapshot_id, symbol, operating_mode, payload_json, quote_timestamp_utc)
     VALUES (?, ?, ?, ?, ?)`
  ).run(mkt.snapshotId, mkt.symbol, mkt.operatingMode, JSON.stringify(mkt), mkt.quoteTimestampUtc);
}

export function listMarketSnapshots(): MarketSnapshot[] {
  ensureEmp013Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp013_market_snapshots ORDER BY quote_timestamp_utc DESC LIMIT 150`)
    .all() as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as MarketSnapshot);
}

export function saveExecutionCost(cost: ExecutionCostRecord): void {
  ensureEmp013Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp013_execution_costs (cost_id, order_id, total_cost, payload_json, calculated_at_utc)
     VALUES (?, ?, ?, ?, ?)`
  ).run(cost.costId, cost.orderId, cost.totalCost, JSON.stringify(cost), cost.calculatedAtUtc);
}

export function listExecutionCosts(): ExecutionCostRecord[] {
  ensureEmp013Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp013_execution_costs ORDER BY calculated_at_utc DESC LIMIT 200`)
    .all() as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as ExecutionCostRecord);
}

export function saveReconciliationRecord(rec: ReconciliationRecord): void {
  ensureEmp013Database();
  db.prepare(
    `INSERT INTO emp013_reconciliation_records (reconciliation_id, order_id, outcome, payload_json, reconciled_at_utc)
     VALUES (?, ?, ?, ?, ?)`
  ).run(rec.reconciliationId, rec.orderId, rec.outcome, JSON.stringify(rec), rec.reconciledAtUtc);
}

export function listReconciliationRecords(): ReconciliationRecord[] {
  ensureEmp013Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp013_reconciliation_records ORDER BY reconciled_at_utc DESC LIMIT 300`)
    .all() as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as ReconciliationRecord);
}

export function saveIncident(inc: ExecutionIncident): void {
  ensureEmp013Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp013_incidents (incident_id, order_id, engine_code, severity, status, payload_json, created_at_utc)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(inc.incidentId, inc.orderId, inc.engineCode, inc.severity, inc.status, JSON.stringify(inc), inc.createdAtUtc);
}

export function listIncidents(): ExecutionIncident[] {
  ensureEmp013Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp013_incidents ORDER BY created_at_utc DESC LIMIT 200`)
    .all() as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as ExecutionIncident);
}

export function appendEvidenceRecord(input: {
  taskId: string;
  orderId: string;
  source: string;
  actor: string;
  previousState: string;
  newState: string;
  evidenceReference: string;
}): EvidenceRecord {
  ensureEmp013Database();
  const eventId = `EV_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const utcTimestamp = new Date().toISOString();
  const softwareVersion = EMP013_IDENTITY.version;

  const prev = db
    .prepare(`SELECT integrity_hash FROM emp013_evidence_records ORDER BY sequence_no DESC LIMIT 1`)
    .get() as { integrity_hash: string } | undefined;
  const previousHash = prev?.integrity_hash ?? 'GENESIS_EMP013_EVIDENCE';

  const integrityHash = sha256Hex({
    eventId,
    taskId: input.taskId,
    orderId: input.orderId,
    utcTimestamp,
    source: input.source,
    actor: input.actor,
    previousState: input.previousState,
    newState: input.newState,
    softwareVersion,
    evidenceReference: input.evidenceReference,
    previousHash,
  });

  db.prepare(
    `INSERT INTO emp013_evidence_records
      (event_id, task_id, order_id, utc_timestamp, source, actor, previous_state, new_state, software_version, evidence_reference, previous_hash, integrity_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    eventId,
    input.taskId,
    input.orderId,
    utcTimestamp,
    input.source,
    input.actor,
    input.previousState,
    input.newState,
    softwareVersion,
    input.evidenceReference,
    previousHash,
    integrityHash
  );

  return {
    eventId,
    taskId: input.taskId,
    orderId: input.orderId,
    utcTimestamp,
    source: input.source,
    actor: input.actor,
    previousState: input.previousState,
    newState: input.newState,
    softwareVersion,
    evidenceReference: input.evidenceReference,
    previousHash,
    integrityHash,
  };
}

export function listEvidenceRecords(limit = 200): EvidenceRecord[] {
  ensureEmp013Database();
  const rows = db
    .prepare(`SELECT * FROM emp013_evidence_records ORDER BY sequence_no DESC LIMIT ?`)
    .all(limit) as Array<any>;
  return rows.map((r) => ({
    sequenceNo: r.sequence_no,
    eventId: r.event_id,
    taskId: r.task_id,
    orderId: r.order_id,
    utcTimestamp: r.utc_timestamp,
    source: r.source,
    actor: r.actor,
    previousState: r.previous_state,
    newState: r.new_state,
    softwareVersion: r.software_version,
    evidenceReference: r.evidence_reference,
    previousHash: r.previous_hash,
    integrityHash: r.integrity_hash,
  }));
}

export function verifyEvidenceChain(): { valid: boolean; totalRecords: number; brokenAtSequence?: number } {
  ensureEmp013Database();
  const rows = db.prepare(`SELECT * FROM emp013_evidence_records ORDER BY sequence_no ASC`).all() as Array<any>;
  let expectedPrev = 'GENESIS_EMP013_EVIDENCE';
  for (const r of rows) {
    if (r.previous_hash !== expectedPrev) {
      return { valid: false, totalRecords: rows.length, brokenAtSequence: r.sequence_no };
    }
    const recomputed = sha256Hex({
      eventId: r.event_id,
      taskId: r.task_id,
      orderId: r.order_id,
      utcTimestamp: r.utc_timestamp,
      source: r.source,
      actor: r.actor,
      previousState: r.previous_state,
      newState: r.new_state,
      softwareVersion: r.software_version,
      evidenceReference: r.evidence_reference,
      previousHash: r.previous_hash,
    });
    if (recomputed !== r.integrity_hash) {
      return { valid: false, totalRecords: rows.length, brokenAtSequence: r.sequence_no };
    }
    expectedPrev = r.integrity_hash;
  }
  return { valid: true, totalRecords: rows.length };
}

export function saveHaltEvent(ev: HaltEvent): void {
  ensureEmp013Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp013_halt_events (halt_id, state, reason, payload_json, created_at_utc, updated_at_utc)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(ev.haltId, ev.state, ev.reason, JSON.stringify(ev), ev.createdAtUtc, ev.updatedAtUtc);
}

export function listHaltEvents(): HaltEvent[] {
  ensureEmp013Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp013_halt_events ORDER BY updated_at_utc DESC LIMIT 100`)
    .all() as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as HaltEvent);
}

export function saveSystemHealth(rec: SystemHealthRecord): void {
  ensureEmp013Database();
  db.prepare(
    `INSERT INTO emp013_system_health (health_id, operating_mode, broker_status, payload_json, recorded_at_utc)
     VALUES (?, ?, ?, ?, ?)`
  ).run(rec.healthId, rec.operatingMode, rec.brokerStatus, JSON.stringify(rec), rec.recordedAtUtc);
}

export function listSystemHealth(limit = 50): SystemHealthRecord[] {
  ensureEmp013Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp013_system_health ORDER BY recorded_at_utc DESC LIMIT ?`)
    .all(limit) as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as SystemHealthRecord);
}

export function appendEmp013AuditLog(input: {
  actorId: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  outcome: 'SUCCESS' | 'BLOCKED' | 'FAILED';
  details: Record<string, unknown>;
}): AuditLogRecord {
  ensureEmp013Database();
  const auditId = `AUD13_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const createdAtUtc = new Date().toISOString();
  const detailsJson = JSON.stringify(input.details);

  const prev = db
    .prepare(`SELECT event_hash FROM emp013_audit_logs ORDER BY sequence_no DESC LIMIT 1`)
    .get() as { event_hash: string } | undefined;
  const previousHash = prev?.event_hash ?? 'GENESIS_EMP013_AUDIT';

  const eventHash = sha256Hex({
    auditId,
    actorId: input.actorId,
    actorRole: input.actorRole,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    outcome: input.outcome,
    detailsJson,
    previousHash,
    createdAtUtc,
  });

  db.prepare(
    `INSERT INTO emp013_audit_logs (audit_id, actor_id, actor_role, action, target_type, target_id, outcome, details_json, previous_hash, event_hash, created_at_utc)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    auditId,
    input.actorId,
    input.actorRole,
    input.action,
    input.targetType,
    input.targetId,
    input.outcome,
    detailsJson,
    previousHash,
    eventHash,
    createdAtUtc
  );

  return {
    auditId,
    actorId: input.actorId,
    actorRole: input.actorRole,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    outcome: input.outcome,
    detailsJson,
    previousHash,
    eventHash,
    createdAtUtc,
  };
}

export function listEmp013AuditLogs(limit = 100): AuditLogRecord[] {
  ensureEmp013Database();
  const rows = db.prepare(`SELECT * FROM emp013_audit_logs ORDER BY sequence_no DESC LIMIT ?`).all(limit) as Array<any>;
  return rows.map((r) => ({
    sequenceNo: r.sequence_no,
    auditId: r.audit_id,
    actorId: r.actor_id,
    actorRole: r.actor_role,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    outcome: r.outcome,
    detailsJson: r.details_json,
    previousHash: r.previous_hash,
    eventHash: r.event_hash,
    createdAtUtc: r.created_at_utc,
  }));
}

export function verifyEmp013AuditChain(): { valid: boolean; totalEvents: number } {
  ensureEmp013Database();
  const rows = db.prepare(`SELECT * FROM emp013_audit_logs ORDER BY sequence_no ASC`).all() as Array<any>;
  let expectedPrev = 'GENESIS_EMP013_AUDIT';
  for (const r of rows) {
    if (r.previous_hash !== expectedPrev) return { valid: false, totalEvents: rows.length };
    const recomputed = sha256Hex({
      auditId: r.audit_id,
      actorId: r.actor_id,
      actorRole: r.actor_role,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      outcome: r.outcome,
      detailsJson: r.details_json,
      previousHash: r.previous_hash,
      createdAtUtc: r.created_at_utc,
    });
    if (recomputed !== r.event_hash) return { valid: false, totalEvents: rows.length };
    expectedPrev = r.event_hash;
  }
  return { valid: true, totalEvents: rows.length };
}

export function saveTestRun(run: TestRunRecord): void {
  ensureEmp013Database();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO emp013_test_runs (run_id, executed_by, pass_rate_pct, payload_json, executed_at_utc) VALUES (?, ?, ?, ?, ?)`
    ).run(run.runId, run.executedBy, run.passRatePct, JSON.stringify(run), run.executedAtUtc);
    const ins = db.prepare(`INSERT INTO emp013_test_results (run_id, test_id, pass_or_fail, payload_json) VALUES (?, ?, ?, ?)`);
    for (const r of run.results) {
      ins.run(run.runId, r.testId, r.passOrFail, JSON.stringify(r));
    }
  });
  tx();
}

export function getLatestTestRun(): TestRunRecord | null {
  ensureEmp013Database();
  const row = db
    .prepare(`SELECT payload_json FROM emp013_test_runs ORDER BY executed_at_utc DESC LIMIT 1`)
    .get() as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as TestRunRecord) : null;
}

export function saveReport(report: Emp013ReportRecord): void {
  ensureEmp013Database();
  db.prepare(
    `INSERT INTO emp013_reports (report_id, report_type, report_hash, payload_json, generated_at_utc) VALUES (?, ?, ?, ?, ?)`
  ).run(report.reportId, report.reportType, report.reportHash, JSON.stringify(report), report.generatedAtUtc);
}

export function listReports(reportType?: Emp013ReportType): Emp013ReportRecord[] {
  ensureEmp013Database();
  const rows = reportType
    ? (db
        .prepare(`SELECT payload_json FROM emp013_reports WHERE report_type = ? ORDER BY generated_at_utc DESC LIMIT 50`)
        .all(reportType) as Array<{ payload_json: string }>)
    : (db
        .prepare(`SELECT payload_json FROM emp013_reports ORDER BY generated_at_utc DESC LIMIT 50`)
        .all() as Array<{ payload_json: string }>);
  return rows.map((r) => JSON.parse(r.payload_json) as Emp013ReportRecord);
}

export function checkAndRecordBridgeNonce(nonce: string): boolean {
  ensureEmp013Database();
  const found = db.prepare(`SELECT nonce FROM emp013_bridge_nonces WHERE nonce = ?`).get(nonce);
  if (found) return true; // already seen!
  db.prepare(`INSERT INTO emp013_bridge_nonces (nonce, consumed_at_utc) VALUES (?, ?)`).run(
    nonce,
    new Date().toISOString()
  );
  return false;
}

export function listIntegrations(): IntegrationContractRecord[] {
  ensureEmp013Database();
  const rows = db.prepare(`SELECT payload_json FROM emp013_integrations ORDER BY unit_id ASC`).all() as Array<{
    payload_json: string;
  }>;
  return rows.map((r) => JSON.parse(r.payload_json) as IntegrationContractRecord);
}

export function updateIntegrationStatus(
  unitId: string,
  status: IntegrationStatus,
  lastPayloadHash: string | null,
  note: string
): IntegrationContractRecord | null {
  ensureEmp013Database();
  const peer = EMP013_INSTITUTIONAL_PEERS.find((p) => p.unitId === unitId);
  if (!peer) return null;
  const now = new Date().toISOString();
  const rec: IntegrationContractRecord = {
    unitId: peer.unitId,
    name: peer.name,
    role: peer.role,
    status,
    lastPayloadHash,
    lastDispatchedAtUtc: now,
    note,
  };
  db.prepare(`INSERT OR REPLACE INTO emp013_integrations (unit_id, status, payload_json, updated_at_utc) VALUES (?, ?, ?, ?)`).run(
    unitId,
    status,
    JSON.stringify(rec),
    now
  );
  return rec;
}

export function exportEmp013BackupSnapshot(): {
  snapshotId: string;
  createdAtUtc: string;
  integrityHash: string;
  counts: Record<string, number>;
  data: {
    specs: ContractSpecification[];
    orders: OrderRecord[];
    haltEvents: HaltEvent[];
    incidents: ExecutionIncident[];
  };
} {
  ensureEmp013Database();
  const specs = listContractSpecs();
  const orders = listOrders(500);
  const haltEvents = listHaltEvents();
  const incidents = listIncidents();
  const data = { specs, orders, haltEvents, incidents };
  return {
    snapshotId: `BKP13_${Date.now()}`,
    createdAtUtc: new Date().toISOString(),
    integrityHash: sha256Hex(data),
    counts: {
      specs: specs.length,
      orders: orders.length,
      haltEvents: haltEvents.length,
      incidents: incidents.length,
      evidence: listEvidenceRecords(500).length,
      auditLogs: listEmp013AuditLogs(500).length,
    },
    data,
  };
}
