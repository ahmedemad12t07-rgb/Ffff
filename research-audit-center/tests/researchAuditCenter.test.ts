import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import express from 'express';
import { describe, expect, it } from 'vitest';
import {
  ReadOnlyAuditReader,
  ReadOnlyAuditViolationError,
  assertReadOnlySql,
  redactSensitiveAuditData,
} from '../db/readOnlyReader.ts';
import {
  computeResearchCompleteness,
  runInstitutionalResearchAudit,
} from '../engine/researchAuditEngine.ts';
import { registerResearchAuditCenterRoutes } from '../api/registerResearchAuditCenterRoutes.ts';
import type { EvidenceRecord } from '../types.ts';

function makeEvidence(classification: EvidenceRecord['classification'], id: string): EvidenceRecord {
  return {
    requirementId: id,
    entityId: 'TEST',
    entityType: 'MIND',
    dimension: 'A',
    dimensionLabelAr: 'الأسس البحثية',
    requirementTitleAr: 'متطلب اختباري',
    requirementDetail: 'detail',
    evidenceSource: 'unit-test',
    implementationLocation: 'test',
    evidenceTimestamp: new Date().toISOString(),
    verificationProcedure: 'check',
    verificationResult: 'result',
    limitations: '',
    confidenceLevel: 'HIGH',
    classification,
    maturityStage: 'IMPLEMENTED',
  };
}

function createTempAuditDb(): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-research-audit-'));
  const dbPath = path.join(dir, 'test.db');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      code TEXT,
      name_ar TEXT,
      name_en TEXT,
      role_title TEXT,
      tier TEXT,
      supervisor_id TEXT,
      status TEXT,
      independence_level TEXT,
      implementation_status TEXT,
      test_status TEXT,
      approval_status TEXT
    );
    CREATE TABLE market_data (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT, timeframe TEXT, ts INTEGER, open REAL, high REAL, low REAL, close REAL,
      volume REAL, spread REAL, data_source TEXT, is_demo INTEGER
    );
    CREATE TABLE emp001_tests (
      test_id TEXT PRIMARY KEY, status TEXT
    );
    CREATE TABLE emp001_experiments (id TEXT PRIMARY KEY);
    CREATE TABLE emp008_market_bars (
      bar_id TEXT PRIMARY KEY, iso_time TEXT, open REAL, high REAL, low REAL, close REAL, is_demonstration INTEGER
    );
    CREATE TABLE emp009_macro_observations (
      data_id TEXT PRIMARY KEY, release_timestamp TEXT, availability_timestamp TEXT, is_demo INTEGER
    );
    CREATE TABLE emp009_test_registry (test_id TEXT PRIMARY KEY, status TEXT);
    CREATE TABLE pg_mind_shadow_comparisons (
      id TEXT PRIMARY KEY, provenance TEXT, evidence_provenance TEXT, simulated_pnl_delta REAL, created_at TEXT
    );
    CREATE TABLE pg_mind_weight_versions (
      id TEXT PRIMARY KEY, evidence_provenance TEXT, created_at TEXT
    );
  `);
  db.prepare(
    `INSERT INTO agents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run('CEO-001', 'CEO-001', 'الرئيس التنفيذي', 'CEO', 'Chief Executive', 'EXECUTIVE', null, 'ACTIVE', 'HIGH', 'IMPLEMENTED', 'NOT_TESTED', 'NOT_APPROVED');
  db.prepare(
    `INSERT INTO agents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run('EMP-001', 'EMP-001', 'هيكل السوق', 'Market Structure', 'Analyst', 'SPECIALIST', 'MGR-001', 'ACTIVE', 'HIGH', 'IMPLEMENTED', 'NOT_TESTED', 'NOT_APPROVED');
  db.prepare(`INSERT INTO emp001_tests VALUES ('T1', 'NOT RUN'), ('T2', 'NOT RUN')`).run();
  db.prepare(`INSERT INTO emp008_market_bars VALUES ('B1', '2026-01-01T00:00:00Z', 2000, 2005, 1998, 2002, 1)`).run();
  db.prepare(`INSERT INTO emp009_macro_observations VALUES ('M1', '2026-01-01', '2026-01-01', 0), ('M2', '2026-01-02', '2026-01-02', 1)`).run();
  db.prepare(`INSERT INTO emp009_test_registry VALUES ('R1', 'BLOCKED')`).run();
  db.prepare(`INSERT INTO pg_mind_shadow_comparisons VALUES ('S1', 'UNRESOLVED_NO_HORIZON_BARS', 'INSUFFICIENT_EVIDENCE', NULL, '2026-01-01')`).run();
  db.prepare(`INSERT INTO pg_mind_weight_versions VALUES ('W1', 'UNKNOWN', '2026-01-01')`).run();
  db.close();
  return { dir, dbPath };
}

describe('SUPREME INSTITUTIONAL RESEARCH AUDIT CENTER — Strict READ-ONLY Guarantees', () => {
  it('blocks mutating SQL keywords and multi-statement injection', () => {
    const forbidden = [
      'INSERT INTO agents VALUES (1)',
      'UPDATE agents SET status = "X"',
      'DELETE FROM agents',
      'DROP TABLE agents',
      'ALTER TABLE agents ADD COLUMN x TEXT',
      'CREATE TABLE evil (id INT)',
      'SELECT * FROM agents; DROP TABLE agents',
      'PRAGMA writable_schema = ON',
      'VACUUM',
      'ATTACH DATABASE "x.db" AS x',
    ];
    for (const sql of forbidden) {
      expect(() => assertReadOnlySql(sql)).toThrow(ReadOnlyAuditViolationError);
    }
    expect(() => assertReadOnlySql('SELECT COUNT(*) FROM agents')).not.toThrow();
    expect(() => assertReadOnlySql('PRAGMA table_info("agents")')).not.toThrow();
    expect(() => assertReadOnlySql('WITH x AS (SELECT 1) SELECT * FROM x')).not.toThrow();
  });

  it('computes completeness strictly excluding NOT APPLICABLE and never counts non-verified items', () => {
    const summary = computeResearchCompleteness([
      makeEvidence('VERIFIED COMPLETE', '1'),
      makeEvidence('PARTIALLY COMPLETE', '2'),
      makeEvidence('NOT COMPLETE', '3'),
      makeEvidence('NOT TESTED', '4'),
      makeEvidence('BLOCKED', '5'),
      makeEvidence('INVALID EVIDENCE', '6'),
      makeEvidence('NOT APPLICABLE', '7'),
      makeEvidence('NOT APPLICABLE', '8'),
    ]);
    expect(summary.total).toBe(8);
    expect(summary.notApplicable).toBe(2);
    expect(summary.applicableTotal).toBe(6);
    expect(summary.verifiedComplete).toBe(1);
    expect(summary.percentage).toBe(16.7);
    expect(summary.displayValue).toBe('16.7%');

    const emptyAssess = computeResearchCompleteness([makeEvidence('NOT APPLICABLE', 'NA1')]);
    expect(emptyAssess.applicableTotal).toBe(0);
    expect(emptyAssess.percentage).toBeNull();
    expect(emptyAssess.displayValue).toBe('NOT ASSESSABLE');
  });

  it('redacts sensitive secrets from audit payloads', () => {
    const out = redactSensitiveAuditData({
      apiKey: 'secret-123',
      nested: { db_password: 'pw', safeField: 'hello' },
    });
    expect(out.apiKey).toBe('[REDACTED]');
    expect(out.nested.db_password).toBe('[REDACTED]');
    expect(out.nested.safeField).toBe('hello');
  });

  it('physically enforces SQLite readonly and leaves DB bytes identical after full audit', () => {
    const { dir, dbPath } = createTempAuditDb();
    try {
      const beforeHash = crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex');

      const ro = new ReadOnlyAuditReader(dbPath);
      expect(ro.open()).toBe(true);
      expect(() => ro.queryAll('DELETE FROM agents')).toThrow(ReadOnlyAuditViolationError);
      ro.close();

      const report = runInstitutionalResearchAudit({ dbPath });
      expect(report.auditMode).toBe('STRICT_READ_ONLY');
      expect(report.readOnlyEnforced).toBe(true);
      expect(report.databaseAccessible).toBe(true);
      expect(report.coverage.totalMindsDiscovered).toBe(2);
      expect(report.finalClassification).toBe('RESEARCH INCOMPLETE');

      // EMP-001 tests are NOT RUN -> must NOT be counted as verified/passed!
      const emp001 = report.minds.find((m) => m.id === 'EMP-001')!;
      expect(emp001.maturityBreakdown.tested).toBe(false);
      expect(emp001.maturityBreakdown.scientificallyDemonstrated).toBe(false);
      const d1 = emp001.evidence.find((e) => e.requirementId === 'EMP-001-D1')!;
      expect(d1.classification).toBe('NOT TESTED');

      // EMP-008 synthetic bars -> INVALID EVIDENCE!
      const emp008Bars = report.dataValidation.summary.find((d) => d.sourceId === 'DATA-EMP008-BARS')!;
      expect(emp008Bars.provenanceClassification).toBe('INVALID EVIDENCE');

      // Verify zero byte-level mutation of SQLite DB
      const afterHash = crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex');
      expect(afterHash).toBe(beforeHash);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects POST, PUT, PATCH, and DELETE with 405 Method Not Allowed on /api/research-audit-center/*', async () => {
    const app = express();
    registerResearchAuditCenterRoutes(app);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const res = await fetch(`http://127.0.0.1:${port}/api/research-audit-center/overview`, { method });
        expect(res.status).toBe(405);
        const json = (await res.json()) as { code?: string };
        expect(json.code).toBe('READ_ONLY_AUDIT_CENTER');
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
