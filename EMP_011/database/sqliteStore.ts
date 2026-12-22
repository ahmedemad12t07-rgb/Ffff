/**
 * EMP-011 – Durable Institutional SQLite Persistence Repository (via server/db.ts)
 * Mirrors the 28-entity EMP-011 schema with transactional writes, SHA-256 hash-chained audit events,
 * SQLite immutability triggers, versioned records, and idempotency keys.
 * Note: Initial status is NOT_ESTABLISHED with zero fabricated accounts or pre-approved risk policies.
 */
import crypto from 'node:crypto';
import { appendAuditLog, db } from '../../server/db.ts';
import type {
  AccountProfileSnapshot,
  AuditEventRecord,
  BrokerSpecificationSnapshot,
  CurrencyRateSnapshot,
  InstitutionalReportRecord,
  MarketPriceSnapshot,
  OpenPositionRecord,
  PendingOrderRecord,
  RiskDecisionRecord,
  RiskPolicyRecord,
  TestCaseExecutionRecord,
} from '../shared/types/index.ts';
import type { HistoricalBacktestValidationResult } from '../core/backtesting/index.ts';

let emp011DbReady = false;

export function sha256Hex(payload: unknown): string {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return crypto.createHash('sha256').update(text).digest('hex');
}

export function ensureEmp011Database(): void {
  if (emp011DbReady) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS emp011_account_snapshots (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      source TEXT NOT NULL,
      timestamp_utc TEXT NOT NULL,
      created_at_utc TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_emp011_acct_ver ON emp011_account_snapshots(account_id, version DESC);

    CREATE TABLE IF NOT EXISTS emp011_broker_specifications (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      version TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL,
      verification_timestamp_utc TEXT NOT NULL,
      created_at_utc TEXT NOT NULL,
      UNIQUE(symbol, version)
    );

    CREATE TABLE IF NOT EXISTS emp011_risk_policies (
      policy_id TEXT PRIMARY KEY,
      version TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      approved_by TEXT,
      approved_at_utc TEXT,
      created_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp011_policy_approvals (
      id TEXT PRIMARY KEY,
      policy_id TEXT NOT NULL,
      approved_by TEXT NOT NULL,
      approver_role TEXT NOT NULL,
      decision TEXT NOT NULL,
      notes TEXT NOT NULL,
      approved_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp011_market_snapshots (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      timestamp_utc TEXT NOT NULL,
      created_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp011_currency_rates (
      id TEXT PRIMARY KEY,
      pair TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      timestamp_utc TEXT NOT NULL,
      created_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp011_open_positions (
      position_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp011_pending_orders (
      order_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp011_risk_decisions (
      decision_id TEXT PRIMARY KEY,
      idempotency_key TEXT UNIQUE,
      request_id TEXT NOT NULL,
      decision TEXT NOT NULL,
      protection_level TEXT NOT NULL,
      policy_version TEXT NOT NULL,
      broker_spec_version TEXT NOT NULL,
      validated_inputs_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      issued_at_utc TEXT NOT NULL,
      expires_at_utc TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_emp011_dec_issued ON emp011_risk_decisions(issued_at_utc DESC);

    CREATE TABLE IF NOT EXISTS emp011_audit_events (
      seq_id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      details_json TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      record_hash TEXT NOT NULL,
      created_at_utc TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp011_audit_no_update
    BEFORE UPDATE ON emp011_audit_events
    BEGIN
      SELECT RAISE(ABORT, 'IMMUTABLE_AUDIT_VIOLATION: emp011_audit_events cannot be updated');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp011_audit_no_delete
    BEFORE DELETE ON emp011_audit_events
    BEGIN
      SELECT RAISE(ABORT, 'IMMUTABLE_AUDIT_VIOLATION: emp011_audit_events cannot be deleted');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp011_decision_no_update
    BEFORE UPDATE ON emp011_risk_decisions
    BEGIN
      SELECT RAISE(ABORT, 'IMMUTABLE_DECISION_VIOLATION: emp011_risk_decisions cannot be updated');
    END;

    CREATE TABLE IF NOT EXISTS emp011_emergency_events (
      id TEXT PRIMARY KEY,
      protection_level TEXT NOT NULL,
      triggers_json TEXT NOT NULL,
      actions_json TEXT NOT NULL,
      halted INTEGER NOT NULL,
      recovered INTEGER NOT NULL DEFAULT 0,
      recovered_by TEXT,
      recovered_at_utc TEXT,
      created_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp011_simulation_runs (
      id TEXT PRIMARY KEY,
      simulation_type TEXT NOT NULL,
      seed INTEGER,
      inputs_json TEXT NOT NULL,
      results_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp011_historical_datasets (
      dataset_id TEXT PRIMARY KEY,
      dataset_name TEXT NOT NULL,
      source TEXT NOT NULL,
      broker_spec_version TEXT NOT NULL,
      fingerprint_sha256 TEXT NOT NULL,
      validation_status TEXT NOT NULL,
      bar_count INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      created_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp011_reports (
      report_id TEXT PRIMARY KEY,
      report_code TEXT NOT NULL,
      report_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp011_test_executions (
      id TEXT PRIMARY KEY,
      run_batch_id TEXT NOT NULL,
      test_id TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      executed_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp011_incidents (
      id TEXT PRIMARY KEY,
      error_class TEXT NOT NULL,
      severity TEXT NOT NULL,
      message TEXT NOT NULL,
      fallback_taken TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp011_integration_records (
      id TEXT PRIMARY KEY,
      peer_id TEXT NOT NULL,
      contract_ver TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      audit_ref TEXT NOT NULL,
      created_at_utc TEXT NOT NULL
    );
  `);
  emp011DbReady = true;
}

export function appendEmp011AuditEvent(params: {
  actorId: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  details?: Record<string, unknown>;
  forceFailForTest?: boolean;
}): AuditEventRecord {
  ensureEmp011Database();
  if (params.forceFailForTest) {
    throw new Error('AUDIT_STORAGE_FAILURE: Forced audit persistence failure');
  }
  const now = new Date().toISOString();
  const prevRow = db
    .prepare(`SELECT record_hash FROM emp011_audit_events ORDER BY seq_id DESC LIMIT 1`)
    .get() as { record_hash: string } | undefined;
  const prevHash = prevRow?.record_hash || 'GENESIS_EMP011_V4';
  const eventId = `AUD011-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const details = params.details || {};
  const recordHash = sha256Hex({
    prevHash,
    eventId,
    actorId: params.actorId,
    actorRole: params.actorRole,
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId,
    details,
    createdAtUtc: now,
  });

  db.prepare(
    `INSERT INTO emp011_audit_events
     (event_id, actor_id, actor_role, action, entity_type, entity_id, details_json, prev_hash, record_hash, created_at_utc)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    eventId,
    params.actorId,
    params.actorRole,
    params.action,
    params.entityType,
    params.entityId,
    JSON.stringify(details),
    prevHash,
    recordHash,
    now
  );

  try {
    appendAuditLog(params.actorId, params.actorRole, `EMP011_${params.action}`, params.entityType, params.entityId, details);
  } catch {
    // Host audit table optional fallback
  }

  return {
    eventId,
    actorId: params.actorId,
    actorRole: params.actorRole,
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId,
    details,
    prevHash,
    recordHash,
    createdAtUtc: now,
  };
}

export function verifyEmp011AuditChain(): {
  valid: boolean;
  totalEntries: number;
  brokenAtSeqId: number | null;
} {
  ensureEmp011Database();
  const rows = db
    .prepare(`SELECT * FROM emp011_audit_events ORDER BY seq_id ASC`)
    .all() as Array<{
    seq_id: number;
    event_id: string;
    actor_id: string;
    actor_role: string;
    action: string;
    entity_type: string;
    entity_id: string;
    details_json: string;
    prev_hash: string;
    record_hash: string;
    created_at_utc: string;
  }>;

  let expectedPrev = 'GENESIS_EMP011_V4';
  for (const row of rows) {
    if (row.prev_hash !== expectedPrev) {
      return { valid: false, totalEntries: rows.length, brokenAtSeqId: row.seq_id };
    }
    const recomputed = sha256Hex({
      prevHash: row.prev_hash,
      eventId: row.event_id,
      actorId: row.actor_id,
      actorRole: row.actor_role,
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      details: JSON.parse(row.details_json || '{}'),
      createdAtUtc: row.created_at_utc,
    });
    if (recomputed !== row.record_hash) {
      return { valid: false, totalEntries: rows.length, brokenAtSeqId: row.seq_id };
    }
    expectedPrev = row.record_hash;
  }

  return { valid: true, totalEntries: rows.length, brokenAtSeqId: null };
}

export function saveAccountSnapshot(snapshot: AccountProfileSnapshot, actorId: string, actorRole: string): AccountProfileSnapshot {
  ensureEmp011Database();
  const latest = getLatestAccountSnapshot(snapshot.accountId);
  const nextVersion = latest ? latest.version + 1 : Math.max(1, snapshot.version || 1);
  const centStatus =
    snapshot.accountType === 'CENT'
      ? snapshot.centConversionVerified && snapshot.moneyScale !== null
        ? 'VERIFIED'
        : 'ACCOUNT_SPECIFICATION_UNVERIFIED'
      : snapshot.moneyScale !== null
      ? 'VERIFIED'
      : 'ACCOUNT_SPECIFICATION_UNVERIFIED';

  const saved: AccountProfileSnapshot = {
    ...snapshot,
    version: nextVersion,
    centVerificationStatus: centStatus,
  };
  const tx = db.transaction(() => {
    const id = `SNAP-${saved.accountId}-v${nextVersion}-${Date.now()}`;
    db.prepare(
      `INSERT INTO emp011_account_snapshots (id, account_id, version, payload_json, source, timestamp_utc, created_at_utc)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, saved.accountId, nextVersion, JSON.stringify(saved), saved.source, saved.timestampUtc, new Date().toISOString());

    appendEmp011AuditEvent({
      actorId,
      actorRole,
      action: 'SAVE_ACCOUNT_SNAPSHOT',
      entityType: 'account_snapshot',
      entityId: id,
      details: { accountId: saved.accountId, version: nextVersion, centStatus, source: saved.source },
    });
  });
  tx();
  return saved;
}

export function getLatestAccountSnapshot(accountId?: string): AccountProfileSnapshot | null {
  ensureEmp011Database();
  const row = accountId
    ? (db
        .prepare(`SELECT payload_json FROM emp011_account_snapshots WHERE account_id = ? ORDER BY version DESC, created_at_utc DESC LIMIT 1`)
        .get(accountId) as { payload_json: string } | undefined)
    : (db
        .prepare(`SELECT payload_json FROM emp011_account_snapshots ORDER BY created_at_utc DESC LIMIT 1`)
        .get() as { payload_json: string } | undefined);
  return row ? (JSON.parse(row.payload_json) as AccountProfileSnapshot) : null;
}

export function saveBrokerSpecification(spec: BrokerSpecificationSnapshot, actorId: string, actorRole: string): BrokerSpecificationSnapshot {
  ensureEmp011Database();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT OR REPLACE INTO emp011_broker_specifications
       (id, symbol, version, verified, payload_json, verification_timestamp_utc, created_at_utc)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      spec.specId,
      spec.symbol,
      spec.version,
      spec.verified ? 1 : 0,
      JSON.stringify(spec),
      spec.verificationTimestampUtc,
      new Date().toISOString()
    );
    appendEmp011AuditEvent({
      actorId,
      actorRole,
      action: 'SAVE_BROKER_SPECIFICATION',
      entityType: 'broker_specification',
      entityId: spec.specId,
      details: { symbol: spec.symbol, version: spec.version, verified: spec.verified, source: spec.source },
    });
  });
  tx();
  return spec;
}

export function getLatestBrokerSpecification(symbol = 'XAUUSD'): BrokerSpecificationSnapshot | null {
  ensureEmp011Database();
  const row = db
    .prepare(`SELECT payload_json FROM emp011_broker_specifications WHERE symbol = ? ORDER BY created_at_utc DESC LIMIT 1`)
    .get(symbol) as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as BrokerSpecificationSnapshot) : null;
}

export function listBrokerSpecifications(): BrokerSpecificationSnapshot[] {
  ensureEmp011Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp011_broker_specifications ORDER BY created_at_utc DESC LIMIT 30`)
    .all() as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as BrokerSpecificationSnapshot);
}

export function createDraftRiskPolicy(policy: RiskPolicyRecord, actorId: string, actorRole: string): RiskPolicyRecord {
  ensureEmp011Database();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO emp011_risk_policies (policy_id, version, status, payload_json, created_by, approved_by, approved_at_utc, created_at_utc)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`
    ).run(policy.policyId, policy.version, 'DRAFT', JSON.stringify(policy), actorId, policy.createdAtUtc);
    appendEmp011AuditEvent({
      actorId,
      actorRole,
      action: 'CREATE_DRAFT_RISK_POLICY',
      entityType: 'risk_policy',
      entityId: policy.policyId,
      details: { version: policy.version },
    });
  });
  tx();
  return policy;
}

export function approveRiskPolicy(policyId: string, approverId: string, approverRole: string, notes: string): RiskPolicyRecord {
  ensureEmp011Database();
  const row = db
    .prepare(`SELECT payload_json FROM emp011_risk_policies WHERE policy_id = ?`)
    .get(policyId) as { payload_json: string } | undefined;
  if (!row) throw new Error('POLICY_NOT_FOUND');
  const target = JSON.parse(row.payload_json) as RiskPolicyRecord;
  const now = new Date().toISOString();
  const approved: RiskPolicyRecord = {
    ...target,
    status: 'APPROVED',
    approvedBy: approverId,
    approvedAtUtc: now,
  };

  const tx = db.transaction(() => {
    // Supersede older approved policies cleanly without deleting history
    const oldApproved = db
      .prepare(`SELECT policy_id, payload_json FROM emp011_risk_policies WHERE status = 'APPROVED' AND policy_id != ?`)
      .all(policyId) as Array<{ policy_id: string; payload_json: string }>;
    for (const old of oldApproved) {
      const oldObj = JSON.parse(old.payload_json) as RiskPolicyRecord;
      oldObj.status = 'SUPERSEDED';
      db.prepare(`UPDATE emp011_risk_policies SET status = 'SUPERSEDED', payload_json = ? WHERE policy_id = ?`).run(
        JSON.stringify(oldObj),
        old.policy_id
      );
    }

    db.prepare(
      `UPDATE emp011_risk_policies SET status = 'APPROVED', approved_by = ?, approved_at_utc = ?, payload_json = ? WHERE policy_id = ?`
    ).run(approverId, now, JSON.stringify(approved), policyId);

    db.prepare(
      `INSERT INTO emp011_policy_approvals (id, policy_id, approved_by, approver_role, decision, notes, approved_at_utc)
       VALUES (?, ?, ?, ?, 'APPROVED', ?, ?)`
    ).run(`APR-${Date.now()}`, policyId, approverId, approverRole, notes, now);

    appendEmp011AuditEvent({
      actorId: approverId,
      actorRole: approverRole,
      action: 'APPROVE_RISK_POLICY',
      entityType: 'risk_policy',
      entityId: policyId,
      details: { version: approved.version, notes },
    });
  });
  tx();
  return approved;
}

export function getActiveRiskPolicy(): RiskPolicyRecord | null {
  ensureEmp011Database();
  const row = db
    .prepare(`SELECT payload_json FROM emp011_risk_policies WHERE status = 'APPROVED' ORDER BY approved_at_utc DESC LIMIT 1`)
    .get() as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as RiskPolicyRecord) : null;
}

export function listRiskPolicies(): RiskPolicyRecord[] {
  ensureEmp011Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp011_risk_policies ORDER BY created_at_utc DESC LIMIT 25`)
    .all() as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as RiskPolicyRecord);
}

export function saveMarketSnapshot(snap: MarketPriceSnapshot): void {
  ensureEmp011Database();
  db.prepare(
    `INSERT INTO emp011_market_snapshots (id, symbol, payload_json, timestamp_utc, created_at_utc)
     VALUES (?, ?, ?, ?, ?)`
  ).run(`MKT-${snap.symbol}-${Date.now()}`, snap.symbol, JSON.stringify(snap), snap.timestampUtc, new Date().toISOString());
}

export function getLatestMarketSnapshot(symbol = 'XAUUSD'): MarketPriceSnapshot | null {
  ensureEmp011Database();
  const row = db
    .prepare(`SELECT payload_json FROM emp011_market_snapshots WHERE symbol = ? ORDER BY timestamp_utc DESC LIMIT 1`)
    .get(symbol) as { payload_json: string } | undefined;
  if (row) return JSON.parse(row.payload_json) as MarketPriceSnapshot;

  // Check unified latest_xauusd_quote in institution_settings before bar close fallback
  if (symbol === 'XAUUSD') {
    try {
      const setting = db
        .prepare(`SELECT value_json FROM institution_settings WHERE key = 'latest_xauusd_quote'`)
        .get() as { value_json?: string } | undefined;
      if (setting?.value_json) {
        const parsed = JSON.parse(setting.value_json) as {
          bid?: number;
          ask?: number;
          spread?: number;
          timestamp?: string;
          dataSource?: string;
        };
        if (
          Number.isFinite(Number(parsed.bid)) &&
          Number.isFinite(Number(parsed.ask)) &&
          Number(parsed.bid) > 0 &&
          Number(parsed.ask) >= Number(parsed.bid)
        ) {
          const bidNum = Number(parsed.bid);
          const askNum = Number(parsed.ask);
          const spreadVal = Number.isFinite(Number(parsed.spread))
            ? Number(parsed.spread)
            : Number((askNum - bidNum).toFixed(2));
          return {
            symbol,
            bid: bidNum.toFixed(2),
            ask: askNum.toFixed(2),
            spreadPoints: Math.round(spreadVal * 100).toString(),
            timestampUtc: parsed.timestamp || new Date().toISOString(),
            source: parsed.dataSource || 'Unified XAUUSD Hub',
            maxAgeSeconds: 180,
            isDemo: false,
          };
        }
      }
    } catch {
      // Fall through to non-demo market_data bar
    }
  }

  // Fallback read-only from strictly non-demo main institution market_data
  const mainBar = db
    .prepare(
      `SELECT close, spread, ts, data_source, is_demo
       FROM market_data
       WHERE symbol = ? AND is_demo = 0
         AND UPPER(data_source) NOT LIKE '%DEMO%'
       ORDER BY ts DESC LIMIT 1`
    )
    .get(symbol) as { close: number; spread: number | null; ts: number; data_source: string; is_demo: number } | undefined;
  if (!mainBar) return null;
  const spreadPts = mainBar.spread ?? 0.35;
  const bid = Number(mainBar.close);
  const ask = Number((bid + spreadPts).toFixed(2));
  return {
    symbol,
    bid: bid.toFixed(2),
    ask: ask.toFixed(2),
    spreadPoints: Math.round(spreadPts * 100).toString(),
    timestampUtc: new Date(mainBar.ts).toISOString(),
    source: mainBar.data_source,
    maxAgeSeconds: 3600,
    isDemo: false,
  };
}

export function saveCurrencyRate(rate: CurrencyRateSnapshot): void {
  ensureEmp011Database();
  db.prepare(
    `INSERT INTO emp011_currency_rates (id, pair, payload_json, timestamp_utc, created_at_utc)
     VALUES (?, ?, ?, ?, ?)`
  ).run(`FX-${rate.pair}-${Date.now()}`, rate.pair, JSON.stringify(rate), rate.timestampUtc, new Date().toISOString());
}

export function getLatestCurrencyRate(fromCurrency: string, toCurrency: string): CurrencyRateSnapshot | null {
  ensureEmp011Database();
  const pairA = `${fromCurrency}${toCurrency}`.toUpperCase();
  const pairB = `${toCurrency}${fromCurrency}`.toUpperCase();
  const row = db
    .prepare(`SELECT payload_json FROM emp011_currency_rates WHERE pair IN (?, ?) ORDER BY timestamp_utc DESC LIMIT 1`)
    .get(pairA, pairB) as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as CurrencyRateSnapshot) : null;
}

export function getOpenPositions(accountId?: string): OpenPositionRecord[] {
  ensureEmp011Database();
  const rows = accountId
    ? (db.prepare(`SELECT payload_json FROM emp011_open_positions WHERE account_id = ?`).all(accountId) as Array<{ payload_json: string }>)
    : (db.prepare(`SELECT payload_json FROM emp011_open_positions`).all() as Array<{ payload_json: string }>);
  return rows.map((r) => JSON.parse(r.payload_json) as OpenPositionRecord);
}

export function getPendingOrders(accountId?: string): PendingOrderRecord[] {
  ensureEmp011Database();
  const rows = accountId
    ? (db.prepare(`SELECT payload_json FROM emp011_pending_orders WHERE account_id = ?`).all(accountId) as Array<{ payload_json: string }>)
    : (db.prepare(`SELECT payload_json FROM emp011_pending_orders`).all() as Array<{ payload_json: string }>);
  return rows.map((r) => JSON.parse(r.payload_json) as PendingOrderRecord);
}

export function replacePositionsAndOrders(
  accountId: string,
  positions: OpenPositionRecord[],
  orders: PendingOrderRecord[]
): void {
  ensureEmp011Database();
  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM emp011_open_positions WHERE account_id = ?`).run(accountId);
    db.prepare(`DELETE FROM emp011_pending_orders WHERE account_id = ?`).run(accountId);
    for (const p of positions) {
      db.prepare(`INSERT INTO emp011_open_positions (position_id, account_id, payload_json, updated_at_utc) VALUES (?, ?, ?, ?)`).run(
        p.positionId,
        accountId,
        JSON.stringify(p),
        now
      );
    }
    for (const o of orders) {
      db.prepare(`INSERT INTO emp011_pending_orders (order_id, account_id, payload_json, updated_at_utc) VALUES (?, ?, ?, ?)`).run(
        o.orderId,
        accountId,
        JSON.stringify(o),
        now
      );
    }
  });
  tx();
}

export function getDecisionByIdempotencyKey(idempotencyKey: string): RiskDecisionRecord | null {
  ensureEmp011Database();
  const row = db
    .prepare(`SELECT payload_json FROM emp011_risk_decisions WHERE idempotency_key = ?`)
    .get(idempotencyKey) as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as RiskDecisionRecord) : null;
}

export function persistRiskDecisionWithAudit(
  record: RiskDecisionRecord,
  actorId: string,
  actorRole: string,
  forceAuditFail = false
): void {
  ensureEmp011Database();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO emp011_risk_decisions
       (decision_id, idempotency_key, request_id, decision, protection_level, policy_version, broker_spec_version, validated_inputs_hash, payload_json, issued_at_utc, expires_at_utc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.decisionId,
      record.idempotencyKey,
      record.requestId,
      record.decision,
      record.protectionLevel,
      record.policyVersion,
      record.brokerSpecVersion,
      record.validatedInputsHash,
      JSON.stringify(record),
      record.issuedAtUtc,
      record.expiresAtUtc
    );

    appendEmp011AuditEvent({
      actorId,
      actorRole,
      action: 'RISK_DECISION_ISSUED',
      entityType: 'risk_decision',
      entityId: record.decisionId,
      details: {
        decision: record.decision,
        protectionLevel: record.protectionLevel,
        policyVersion: record.policyVersion,
        reasonCodes: record.reasonCodes,
      },
      forceFailForTest: forceAuditFail,
    });
  });
  tx();
}

export function listRiskDecisions(limit = 50): RiskDecisionRecord[] {
  ensureEmp011Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp011_risk_decisions ORDER BY issued_at_utc DESC LIMIT ?`)
    .all(limit) as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as RiskDecisionRecord);
}

export function getActiveEmergencyHalt(): { halted: boolean; eventId: string | null; protectionLevel: string | null; triggers: string[] } {
  ensureEmp011Database();
  const row = db
    .prepare(`SELECT id, protection_level, triggers_json, halted, recovered FROM emp011_emergency_events ORDER BY created_at_utc DESC LIMIT 1`)
    .get() as { id: string; protection_level: string; triggers_json: string; halted: number; recovered: number } | undefined;
  if (!row || row.halted === 0 || row.recovered === 1) {
    return { halted: false, eventId: null, protectionLevel: null, triggers: [] };
  }
  return {
    halted: true,
    eventId: row.id,
    protectionLevel: row.protection_level,
    triggers: JSON.parse(row.triggers_json || '[]') as string[],
  };
}

export function triggerEmergencyHalt(params: {
  protectionLevel: string;
  triggers: string[];
  actions: string[];
  actorId: string;
  actorRole: string;
}): string {
  ensureEmp011Database();
  const id = `EMG-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO emp011_emergency_events (id, protection_level, triggers_json, actions_json, halted, recovered, created_at_utc)
       VALUES (?, ?, ?, ?, 1, 0, ?)`
    ).run(id, params.protectionLevel, JSON.stringify(params.triggers), JSON.stringify(params.actions), now);

    appendEmp011AuditEvent({
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: 'EMERGENCY_HALT_TRIGGERED',
      entityType: 'emergency_event',
      entityId: id,
      details: { protectionLevel: params.protectionLevel, triggers: params.triggers, actions: params.actions },
    });
  });
  tx();
  return id;
}

export function approveEmergencyRecovery(params: {
  actorId: string;
  actorRole: string;
  reason: string;
  verifiedConditions: string[];
}): { recoveredCount: number } {
  ensureEmp011Database();
  const now = new Date().toISOString();
  let updated = 0;
  const tx = db.transaction(() => {
    const res = db
      .prepare(`UPDATE emp011_emergency_events SET recovered = 1, recovered_by = ?, recovered_at_utc = ? WHERE halted = 1 AND recovered = 0`)
      .run(params.actorId, now);
    updated = res.changes;
    appendEmp011AuditEvent({
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: 'EMERGENCY_RECOVERY_APPROVED',
      entityType: 'emergency_event',
      entityId: 'ACTIVE_HALT',
      details: { reason: params.reason, verifiedConditions: params.verifiedConditions, recoveredCount: updated },
    });
  });
  tx();
  return { recoveredCount: updated };
}

export function listAuditEvents(limit = 80): AuditEventRecord[] {
  ensureEmp011Database();
  const rows = db
    .prepare(`SELECT * FROM emp011_audit_events ORDER BY seq_id DESC LIMIT ?`)
    .all(limit) as Array<{
    seq_id: number;
    event_id: string;
    actor_id: string;
    actor_role: string;
    action: string;
    entity_type: string;
    entity_id: string;
    details_json: string;
    prev_hash: string;
    record_hash: string;
    created_at_utc: string;
  }>;
  return rows.map((r) => ({
    seqId: r.seq_id,
    eventId: r.event_id,
    actorId: r.actor_id,
    actorRole: r.actor_role,
    action: r.action,
    entityType: r.entity_type,
    entityId: r.entity_id,
    details: JSON.parse(r.details_json || '{}'),
    prevHash: r.prev_hash,
    recordHash: r.record_hash,
    createdAtUtc: r.created_at_utc,
  }));
}

export function saveSimulationRun(params: {
  simulationType: string;
  seed: number | null;
  inputs: Record<string, unknown>;
  results: Record<string, unknown>;
  createdBy: string;
}): string {
  ensureEmp011Database();
  const id = `SIM-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  db.prepare(
    `INSERT INTO emp011_simulation_runs (id, simulation_type, seed, inputs_json, results_json, created_by, created_at_utc)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, params.simulationType, params.seed, JSON.stringify(params.inputs), JSON.stringify(params.results), params.createdBy, new Date().toISOString());
  return id;
}

export function saveHistoricalDataset(res: HistoricalBacktestValidationResult): void {
  ensureEmp011Database();
  db.prepare(
    `INSERT INTO emp011_historical_datasets
     (dataset_id, dataset_name, source, broker_spec_version, fingerprint_sha256, validation_status, bar_count, payload_json, created_at_utc)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    res.datasetId,
    res.datasetName,
    res.source,
    res.brokerSpecVersion,
    res.fingerprintSha256,
    res.validationStatus,
    res.barCount,
    JSON.stringify(res),
    res.validatedAtUtc
  );
}

export function listHistoricalDatasets(): HistoricalBacktestValidationResult[] {
  ensureEmp011Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp011_historical_datasets ORDER BY created_at_utc DESC LIMIT 20`)
    .all() as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as HistoricalBacktestValidationResult);
}

export function saveReportRecord(report: InstitutionalReportRecord): void {
  ensureEmp011Database();
  db.prepare(
    `INSERT INTO emp011_reports (report_id, report_code, report_hash, payload_json, created_at_utc)
     VALUES (?, ?, ?, ?, ?)`
  ).run(report.reportId, report.reportCode, report.reportHash, JSON.stringify(report), report.timestampUtc);
}

export function listReports(limit = 30): InstitutionalReportRecord[] {
  ensureEmp011Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp011_reports ORDER BY created_at_utc DESC LIMIT ?`)
    .all(limit) as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as InstitutionalReportRecord);
}

export function saveTestExecutions(batchId: string, results: TestCaseExecutionRecord[]): void {
  ensureEmp011Database();
  const tx = db.transaction(() => {
    for (const r of results) {
      db.prepare(
        `INSERT INTO emp011_test_executions (id, run_batch_id, test_id, status, payload_json, executed_at_utc)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(`${batchId}-${r.testId}`, batchId, r.testId, r.status, JSON.stringify(r), r.executedAtUtc);
    }
  });
  tx();
}

export function getLatestTestBatch(): TestCaseExecutionRecord[] {
  ensureEmp011Database();
  const latestBatch = db
    .prepare(`SELECT run_batch_id FROM emp011_test_executions ORDER BY executed_at_utc DESC LIMIT 1`)
    .get() as { run_batch_id: string } | undefined;
  if (!latestBatch) return [];
  const rows = db
    .prepare(`SELECT payload_json FROM emp011_test_executions WHERE run_batch_id = ? ORDER BY test_id ASC`)
    .all(latestBatch.run_batch_id) as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as TestCaseExecutionRecord);
}

export function recordIncident(params: {
  errorClass: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  message: string;
  fallbackTaken: string;
}): string {
  ensureEmp011Database();
  const id = `INC011-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  db.prepare(
    `INSERT INTO emp011_incidents (id, error_class, severity, message, fallback_taken, resolved, created_at_utc)
     VALUES (?, ?, ?, ?, ?, 0, ?)`
  ).run(id, params.errorClass, params.severity, params.message, params.fallbackTaken, new Date().toISOString());
  return id;
}

export function listIncidents(limit = 30): Array<{
  id: string;
  errorClass: string;
  severity: string;
  message: string;
  fallbackTaken: string;
  resolved: boolean;
  createdAtUtc: string;
}> {
  ensureEmp011Database();
  const rows = db
    .prepare(`SELECT * FROM emp011_incidents ORDER BY created_at_utc DESC LIMIT ?`)
    .all(limit) as Array<{
    id: string;
    error_class: string;
    severity: string;
    message: string;
    fallback_taken: string;
    resolved: number;
    created_at_utc: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    errorClass: r.error_class,
    severity: r.severity,
    message: r.message,
    fallbackTaken: r.fallback_taken,
    resolved: r.resolved === 1,
    createdAtUtc: r.created_at_utc,
  }));
}

export function getEmp011PersistenceCounts(): Record<string, number> {
  ensureEmp011Database();
  const tables = [
    'emp011_account_snapshots',
    'emp011_broker_specifications',
    'emp011_risk_policies',
    'emp011_risk_decisions',
    'emp011_audit_events',
    'emp011_emergency_events',
    'emp011_simulation_runs',
    'emp011_historical_datasets',
    'emp011_reports',
    'emp011_test_executions',
    'emp011_incidents',
  ];
  const counts: Record<string, number> = {};
  for (const t of tables) {
    const r = db.prepare(`SELECT COUNT(*) as c FROM ${t}`).get() as { c: number };
    counts[t] = r.c;
  }
  return counts;
}
