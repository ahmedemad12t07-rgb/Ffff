import http from 'http';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as offlineMode from '../../offlineMode.ts';
import { db } from '../../db.ts';
import { createPersistentSession, type AuthUser } from '../../auth.ts';
import { registerApiRoutes } from '../../routes.ts';
import {
  InterMindBusError,
  acknowledgeInterMindMessage,
  isInstitutionalUnitImplemented,
  isValidInstitutionalUnit,
  listDeadLetterMessages,
  listInterMindMessages,
  recordDeadLetterMessage,
  retryDeadLetterMessage,
  sendInterMindMessage,
} from '../interMindBus.ts';
import { dispatchPeerCollaborationPacket } from '../marketIntelligenceEngine.ts';
import { collaborateFromMgr2 } from '../strategyDirectorEngine.ts';
import { acknowledgeUnifiedMgr4Message, sendUnifiedMgr4Message } from '../qualityAuditDirectorEngine.ts';
import { sendEmp002IntegrationMessage } from '../../emp002/governanceMonitoringAndReportModule.ts';
import { buildEmp004InstitutionalContract } from '../../../emp004/src/audit/auditAndGovernanceEngine.ts';
import { generateEmp004ResearchFixture, persistEmp004Dataset } from '../../../emp004/src/datasets/dataValidationEngine.ts';
import { dispatchInstitutionalHandoff } from '../../../EMP_005_QUANT/backend/governance/portfolioFailureAndHandoffEngine.ts';
import { generateSyntheticDemoDataset } from '../../../EMP_006_LIQUIDITY/backend_ts/dataEngine.ts';
import { ensureEmp006Database, sha256Hex } from '../../../EMP_006_LIQUIDITY/backend_ts/db.ts';
import {
  buildInstitutionalContractPacket,
  validateAndImportContractPacket,
} from '../../../EMP_006_LIQUIDITY/backend_ts/governanceReportAndHandoffEngine.ts';
import { dispatchEmp009PeerContracts } from '../../../EMP_009/src/integrations/contracts.ts';

function startTestServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  registerApiRoutes(app);
  const server = http.createServer(app);
  return new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function getOrSeedTestAdmin(): { user: AuthUser; token: string } {
  let row = db
    .prepare(`SELECT id, email, full_name, role_id, status FROM users WHERE role_id = 'SUPER ADMIN' AND status = 'ACTIVE' LIMIT 1`)
    .get() as AuthUser | undefined;
  if (!row) {
    const id = 'USR-AUDIT-ADMIN';
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, email, full_name, password_hash, role_id, status, created_at)
       VALUES (?, 'audit-admin@supreme.local', 'Audit Admin', 'unused', 'SUPER ADMIN', 'ACTIVE', ?)`
    ).run(id, now);
    row = {
      id,
      email: 'audit-admin@supreme.local',
      full_name: 'Audit Admin',
      role_id: 'SUPER ADMIN',
      status: 'ACTIVE',
    };
  }
  const session = createPersistentSession(row, false, 'vitest-inter-mind');
  return { user: row, token: session.accessToken };
}

function getOrSeedViewerUser(): { user: AuthUser; token: string } {
  let row = db
    .prepare(`SELECT id, email, full_name, role_id, status FROM users WHERE id = 'USR-AUDIT-VIEWER' LIMIT 1`)
    .get() as AuthUser | undefined;
  if (!row) {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, email, full_name, password_hash, role_id, status, created_at)
       VALUES ('USR-AUDIT-VIEWER', 'viewer@supreme.local', 'Viewer User', 'unused', 'VIEWER', 'ACTIVE', ?)`
    ).run(now);
    row = {
      id: 'USR-AUDIT-VIEWER',
      email: 'viewer@supreme.local',
      full_name: 'Viewer User',
      role_id: 'VIEWER',
      status: 'ACTIVE',
    };
  }
  const session = createPersistentSession(row, false, 'vitest-viewer');
  return { user: row, token: session.accessToken };
}

describe('Inter-Mind Integration Deep Audit & Repair Verification', () => {
  let server: http.Server;
  let baseUrl: string;
  let adminToken: string;
  let adminUser: AuthUser;
  let viewerToken: string;

  beforeAll(async () => {
    const started = await startTestServer();
    server = started.server;
    baseUrl = started.baseUrl;
    const admin = getOrSeedTestAdmin();
    adminToken = admin.token;
    adminUser = admin.user;
    viewerToken = getOrSeedViewerUser().token;
  });

  beforeEach(() => {
    vi.spyOn(offlineMode, 'isOfflineBuildMode').mockReturnValue(true);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('verifies all 20 institutional minds are registered and marked IMPLEMENTED', () => {
    const units = ['CEO-001', 'MGR-001', 'MGR-002', 'MGR-003', 'MGR-004'];
    for (let i = 1; i <= 15; i++) {
      units.push(`EMP-${String(i).padStart(3, '0')}`);
    }
    expect(units.length).toBe(20);
    for (const u of units) {
      expect(isValidInstitutionalUnit(u)).toBe(true);
      expect(isInstitutionalUnitImplemented(u)).toBe(true);
    }
    expect(isValidInstitutionalUnit('GHOST-999')).toBe(false);
    expect(isInstitutionalUnitImplemented('GHOST-999')).toBe(false);
  });

  it('routes direct messages with SHA-256 payload hash, idempotency deduplication, ACK guard, and DLQ capture', () => {
    const sent1 = sendInterMindMessage({
      senderId: 'mgr-001',
      receiverId: 'mgr-003',
      subject: 'Test Direct Bus',
      body: 'Volatility alert payload',
      payload: { atr: 12.4 },
      idempotencyKey: '  IDEM-DIRECT-BUS-001  ',
      humanActorId: adminUser.id,
    });
    expect(sent1.deduplicated).toBe(false);
    expect(sent1.message.sender_id).toBe('MGR-001');
    expect(sent1.message.receiver_id).toBe('MGR-003');
    expect(sent1.message.status).toBe('DELIVERED');
    expect(sent1.payloadHash).toMatch(/^[a-f0-9]{64}$/);

    // Duplicate with whitespace around idempotency key deduplicates cleanly
    const sent2 = sendInterMindMessage({
      senderId: 'MGR-001',
      receiverId: 'MGR-003',
      subject: 'Test Direct Bus',
      body: 'Volatility alert payload',
      idempotencyKey: 'IDEM-DIRECT-BUS-001',
    });
    expect(sent2.deduplicated).toBe(true);
    expect(sent2.message.id).toBe(sent1.message.id);

    // Wrong receiver cannot ACK when expectedReceiverId is specified
    expect(() =>
      acknowledgeInterMindMessage(sent1.message.id, adminUser.id, { expectedReceiverId: 'MGR-002' })
    ).toThrow(InterMindBusError);

    // Valid ACK is idempotent
    const ack1 = acknowledgeInterMindMessage(sent1.message.id, adminUser.id, {
      expectedReceiverId: 'MGR-003',
      note: 'Received and logged',
    });
    expect(ack1.alreadyAcknowledged).toBe(false);
    expect(ack1.message.status).toBe('ACKNOWLEDGED');

    const ack2 = acknowledgeInterMindMessage(sent1.message.id, adminUser.id, {
      expectedReceiverId: 'MGR-003',
    });
    expect(ack2.alreadyAcknowledged).toBe(true);

    // Unknown receiver records DLQ entry when deadLetterOnFailure=true
    expect(() =>
      sendInterMindMessage({
        senderId: 'MGR-001',
        receiverId: 'UNKNOWN-999',
        subject: 'Bad Target',
        body: 'Should fail and log DLQ',
        deadLetterOnFailure: true,
      })
    ).toThrow(/UNKNOWN-999/);

    const dlqItems = listDeadLetterMessages(20);
    expect(dlqItems.some((d) => d.receiver_id === 'UNKNOWN-999' && d.reason.includes('UNKNOWN_RECEIVER_UNIT'))).toBe(true);
  });

  it('retries a DLQ message onto agent_messages, preserves DLQ audit row, and blocks double retry', () => {
    const dlq = recordDeadLetterMessage({
      senderId: 'CEO-001',
      receiverId: 'EMP-007',
      reason: 'SIMULATED_TRANSIENT_FAILURE',
      payload: { subject: 'DLQ Recovery Test', body: 'Retry payload intact' },
      retryCount: 1,
    });

    const retried = retryDeadLetterMessage(dlq.id, adminUser.id, adminUser.role_id);
    expect(retried.retryCount).toBe(2);
    expect(retried.message.receiver_id).toBe('EMP-007');
    expect(retried.message.status).toBe('DELIVERED');

    // Audit row preserved with updated reason and retry_count
    const row = db.prepare(`SELECT reason, retry_count, payload_json FROM dead_letter_queue WHERE id = ?`).get(dlq.id) as {
      reason: string;
      retry_count: number;
      payload_json: string;
    };
    expect(row.retry_count).toBe(2);
    expect(row.reason).toContain(`RETRIED_OK:${retried.message.id}`);
    expect(JSON.parse(row.payload_json).resolved).toBe(true);

    // Double retry is blocked with 409
    try {
      retryDeadLetterMessage(dlq.id, adminUser.id, adminUser.role_id);
      expect.unreachable('Expected ERR_DLQ_ALREADY_RETRIED');
    } catch (err) {
      expect(err).toBeInstanceOf(InterMindBusError);
      expect((err as InterMindBusError).httpStatus).toBe(409);
    }
  });

  it('routes MGR-001 and MGR-002 collaborations as VERIFIED_CHANNEL onto agent_messages', () => {
    for (const peer of ['MGR-002', 'MGR-003', 'MGR-004'] as const) {
      const log = dispatchPeerCollaborationPacket(peer, null, adminUser.id, adminUser.role_id) as {
        channel_status: string;
        channel_verified: number;
        payload_json: string;
      };
      expect(log.channel_status).toBe('VERIFIED_CHANNEL');
      expect(log.channel_verified).toBe(1);
      const parsed = JSON.parse(log.payload_json) as { messageId: string };
      const inbox = listInterMindMessages({ senderId: 'MGR-001', receiverId: peer, limit: 20 });
      expect(inbox.some((m) => m.id === parsed.messageId && m.status === 'DELIVERED')).toBe(true);
    }

    for (const peer of ['MGR-001', 'MGR-003', 'MGR-004', 'CEO-001'] as const) {
      const log = collaborateFromMgr2({ peerId: peer, notes: `Audit sync to ${peer}` }, adminUser.id, adminUser.role_id);
      expect(log.channelStatus).toBe('VERIFIED_CHANNEL');
      expect(log.channelVerified).toBe(true);
      const inbox = listInterMindMessages({ senderId: 'MGR-002', receiverId: peer, limit: 20 });
      expect(inbox.some((m) => m.id === log.messageId && m.status === 'DELIVERED')).toBe(true);
    }
  });

  it('fixes MGR-004 unified message idempotency, preserves finding_reference, validates receiver, and mirrors to bus', () => {
    const first = sendUnifiedMgr4Message({
      taskId: 'TASK-SHARED-MGR4',
      senderId: adminUser.id,
      receiverId: 'MGR-003',
      messageType: 'AUDIT_FINDING',
      evidenceReference: 'EV-001',
      findingReference: 'FIND-ALPHA-1',
      priority: 'HIGH',
      idempotencyKey: 'M4-IDEM-A1',
    }) as unknown as { message_id: string; finding_reference: string; status: string };
    expect(first.status).toBe('SENT');
    expect(first.finding_reference).toBe('FIND-ALPHA-1');

    // Different idempotency key on the SAME taskId must SUCCEED
    const second = sendUnifiedMgr4Message({
      taskId: 'TASK-SHARED-MGR4',
      senderId: adminUser.id,
      receiverId: 'MGR-003',
      messageType: 'AUDIT_FOLLOWUP',
      evidenceReference: 'EV-002',
      findingReference: 'FIND-ALPHA-2',
      priority: 'MEDIUM',
      idempotencyKey: 'M4-IDEM-A2',
    }) as unknown as { message_id: string; finding_reference: string; status: string };
    expect(second.status).toBe('SENT');
    expect(second.finding_reference).toBe('FIND-ALPHA-2');
    expect(second.message_id).not.toBe(first.message_id);

    // Duplicate idempotency key must throw 409
    try {
      sendUnifiedMgr4Message({
        taskId: 'TASK-OTHER',
        senderId: adminUser.id,
        receiverId: 'MGR-003',
        messageType: 'AUDIT_FINDING',
        evidenceReference: 'EV-003',
        priority: 'LOW',
        idempotencyKey: 'M4-IDEM-A1',
      });
      expect.unreachable('Expected duplicate 409');
    } catch (err) {
      expect(err).toBeInstanceOf(InterMindBusError);
      expect((err as InterMindBusError).httpStatus).toBe(409);
    }

    // Unknown receiver must throw 400
    try {
      sendUnifiedMgr4Message({
        senderId: adminUser.id,
        receiverId: 'NO-SUCH-MIND',
        messageType: 'AUDIT_FINDING',
        evidenceReference: 'EV-004',
        priority: 'LOW',
      });
      expect.unreachable('Expected unknown receiver 400');
    } catch (err) {
      expect(err).toBeInstanceOf(InterMindBusError);
      expect((err as InterMindBusError).httpStatus).toBe(400);
    }

    // Mirrored onto agent_messages using MGR-004 fallback for human sender
    const mirrored = listInterMindMessages({ senderId: 'MGR-004', receiverId: 'MGR-003', limit: 20 });
    expect(mirrored.some((m) => m.subject.includes('AUDIT_FINDING'))).toBe(true);
    expect(mirrored.some((m) => m.subject.includes('AUDIT_FOLLOWUP'))).toBe(true);

    // Idempotent ACK
    const ack1 = acknowledgeUnifiedMgr4Message(first.message_id, adminUser.id) as { status: string; acknowledged_at: string };
    expect(ack1.status).toBe('ACKNOWLEDGED');
    const ack2 = acknowledgeUnifiedMgr4Message(first.message_id, adminUser.id) as { status: string; acknowledged_at: string };
    expect(ack2.status).toBe('ACKNOWLEDGED');
    expect(ack2.acknowledged_at).toBe(ack1.acknowledged_at);
  });

  it('delivers EMP-002, EMP-004, EMP-005, EMP-006, and EMP-009 specialist bridges onto agent_messages', () => {
    // EMP-002
    const e2 = sendEmp002IntegrationMessage(
      {
        targetUnit: 'MGR-001',
        direction: 'OUTBOUND_ANALYSIS',
        payload: { zone: 'H4-OB' },
        idempotencyKey: '  EMP2-BRIDGE-001  ',
      },
      adminUser.id,
      adminUser.role_id
    );
    expect(e2.deduplicated).toBe(false);
    expect(e2.message.delivery_status).toBe('SENT_LOCAL_BUS');
    const e2Dup = sendEmp002IntegrationMessage(
      {
        targetUnit: 'MGR-001',
        direction: 'OUTBOUND_ANALYSIS',
        payload: { zone: 'H4-OB' },
        idempotencyKey: 'EMP2-BRIDGE-001',
      },
      adminUser.id,
      adminUser.role_id
    );
    expect(e2Dup.deduplicated).toBe(true);
    expect(listInterMindMessages({ senderId: 'EMP-002', receiverId: 'MGR-001', limit: 20 }).length).toBeGreaterThan(0);

    // EMP-004
    const ds4 = persistEmp004Dataset(
      { timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', rawCandles: generateEmp004ResearchFixture('M15', 70) },
      'AUDIT_TEST'
    );
    expect(() => buildEmp004InstitutionalContract('FAKE-999', ds4.datasetId, adminUser.id, adminUser.role_id)).toThrow(
      InterMindBusError
    );
    const c4 = buildEmp004InstitutionalContract('EMP-001', ds4.datasetId, adminUser.id, adminUser.role_id);
    expect(c4.OPERATIONAL_STATUS).toBe('CONTRACT_VALIDATED_LOCAL');
    expect(listInterMindMessages({ senderId: 'EMP-004', receiverId: 'EMP-001', limit: 20 }).length).toBeGreaterThan(0);

    // EMP-005 (including fan-out EMP-001..004 and idempotency)
    expect(() =>
      dispatchInstitutionalHandoff({
        targetUnit: 'INVALID-UNIT' as 'MGR-002',
        strategyId: 'EMP5-STRAT-001',
        summary: 'Should reject',
        metricsPayload: {},
        actorId: adminUser.id,
        actorRole: adminUser.role_id,
      })
    ).toThrow(InterMindBusError);

    const ho1 = dispatchInstitutionalHandoff({
      targetUnit: 'EMP-001..004',
      strategyId: 'EMP5-STRAT-001',
      summary: 'Fan-out test package',
      metricsPayload: { sharpe: 1.4 },
      idempotencyKey: 'E5-HO-IDEM-001',
      actorId: adminUser.id,
      actorRole: adminUser.role_id,
    });
    const ho2 = dispatchInstitutionalHandoff({
      targetUnit: 'EMP-001..004',
      strategyId: 'EMP5-STRAT-001',
      summary: 'Fan-out test package',
      metricsPayload: { sharpe: 1.4 },
      idempotencyKey: 'E5-HO-IDEM-001',
      actorId: adminUser.id,
      actorRole: adminUser.role_id,
    });
    expect(ho2.handoffId).toBe(ho1.handoffId);
    for (const r of ['EMP-001', 'EMP-002', 'EMP-003', 'EMP-004']) {
      expect(listInterMindMessages({ senderId: 'EMP-005', receiverId: r, limit: 20 }).length).toBeGreaterThan(0);
    }

    // EMP-006 outbound bus delivery + inbound payloadHash tamper guard
    ensureEmp006Database();
    const ds6 = generateSyntheticDemoDataset('M15', 80, adminUser.id, adminUser.role_id, 'BUS_AUDIT_M15');
    const pkt6 = buildInstitutionalContractPacket('MGR-003', ds6.datasetId, adminUser.id, adminUser.role_id);
    expect(listInterMindMessages({ senderId: 'EMP-006', receiverId: 'MGR-003', limit: 20 }).length).toBeGreaterThan(0);

    // Valid wrapped payload passes
    const validWrap = {
      sourceEmployee: 'EMP-006',
      instrument: 'XAUUSD',
      contractVersion: 'EMP006-CONTRACT-V3.0.0',
      payload: pkt6.payload,
      payloadHash: sha256Hex(JSON.stringify(pkt6.payload)),
    };
    expect(validateAndImportContractPacket(validWrap, adminUser.id, adminUser.role_id).valid).toBe(true);

    // Tampered wrapped payload is rejected
    expect(() =>
      validateAndImportContractPacket(
        {
          ...validWrap,
          payload: { ...pkt6.payload, levelsCount: 999999 },
        },
        adminUser.id,
        adminUser.role_id
      )
    ).toThrow(/ERR_CONTRACT_HASH_MISMATCH/);

    // EMP-009 computes real liveExternalFeedsConnected and delivers to agent_messages including EMP-014/015 when schemas exist
    const contracts9 = dispatchEmp009PeerContracts(adminUser.id, adminUser.role_id, '2026-03-28T00:00:00Z');
    expect(contracts9.find((c) => c.peerId === 'EMP-014')?.deliveryStatus).toBe('DELIVERED');
    expect(contracts9.find((c) => c.peerId === 'EMP-015')?.deliveryStatus).toBe('DELIVERED');
    const ceoPkt = contracts9.find((c) => c.peerId === 'CEO-001')!;
    expect(ceoPkt.deliveryStatus).toBe('DELIVERED');
    const expectedLiveCount = (
      db.prepare(`SELECT COUNT(*) as c FROM emp009_sources WHERE connection_status IN ('LIVE', 'CONNECTED')`).get() as {
        c: number;
      }
    ).c;
    expect(ceoPkt.payload.liveExternalFeedsConnected).toBe(expectedLiveCount);
    expect(listInterMindMessages({ senderId: 'EMP-009', receiverId: 'CEO-001', limit: 20 }).length).toBeGreaterThan(0);
    expect(listInterMindMessages({ senderId: 'EMP-009', receiverId: 'MGR-001', limit: 20 }).length).toBeGreaterThan(0);
  });

  it('validates HTTP routes for /api/tasks, /api/messages, /api/agents/:id/inbox, /api/dlq, /api/mgr4/v2/messages, and /api/emp002/integration/send', async () => {
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    };

    // Unknown task PATCH returns 404
    const patch404 = await fetch(`${baseUrl}/api/tasks/TASK-DOES-NOT-EXIST`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ status: 'IN_PROGRESS' }),
    });
    expect(patch404.status).toBe(404);

    // Task creation with unknown agent returns 400
    const badTask = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        title: 'Bad Agent Task',
        assignedAgentId: 'FAKE-000',
        acceptanceCriteria: 'Should fail',
      }),
    });
    expect(badTask.status).toBe(400);

    // Valid task creation delivers message to agent inbox
    const goodTask = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        title: 'HTTP Bus Task',
        assignedAgentId: 'EMP-003',
        supervisorId: 'CEO-001',
        acceptanceCriteria: 'Verify inbox receipt',
        idempotencyKey: 'HTTP-TASK-IDEM-1',
      }),
    });
    expect(goodTask.status).toBe(201);
    const created = (await goodTask.json()) as { id: string };

    // Duplicate task returns 409
    const dupTask = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        title: 'HTTP Bus Task',
        assignedAgentId: 'EMP-003',
        acceptanceCriteria: 'Verify inbox receipt',
        idempotencyKey: 'HTTP-TASK-IDEM-1',
      }),
    });
    expect(dupTask.status).toBe(409);

    // Agent inbox includes task message
    const inboxRes = await fetch(`${baseUrl}/api/agents/EMP-003/inbox`, { headers: authHeaders });
    expect(inboxRes.status).toBe(200);
    const inbox = (await inboxRes.json()) as { messages: Array<{ id: string; task_id: string }> };
    const taskMsg = inbox.messages.find((m) => m.task_id === created.id);
    expect(taskMsg).toBeTruthy();

    // Unknown inbox returns 404
    const badInbox = await fetch(`${baseUrl}/api/agents/NOPE-123/inbox`, { headers: authHeaders });
    expect(badInbox.status).toBe(404);

    // ACK via HTTP route
    const ackRes = await fetch(`${baseUrl}/api/messages/${taskMsg!.id}/ack`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ receiverId: 'EMP-003', note: 'HTTP ACK ok' }),
    });
    expect(ackRes.status).toBe(200);
    const ackBody = (await ackRes.json()) as { message: { status: string } };
    expect(ackBody.message.status).toBe('ACKNOWLEDGED');

    // MGR-004 invalid receiver returns 400 (not 409)
    const badMgr4 = await fetch(`${baseUrl}/api/mgr4/v2/messages`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        receiverId: 'NON-EXISTENT-99',
        messageType: 'AUDIT_NOTE',
        evidenceReference: 'EV-HTTP-1',
      }),
    });
    expect(badMgr4.status).toBe(400);

    // EMP-002 invalid direction/unit returns 400
    const badEmp2 = await fetch(`${baseUrl}/api/emp002/integration/send`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        targetUnit: 'EMP-003',
        direction: 'OUTBOUND_ANALYSIS',
        idempotencyKey: 'BAD-E2',
      }),
    });
    expect(badEmp2.status).toBe(400);

    // Direct message to unknown unit with deadLetterOnFailure logs DLQ, viewer denied DLQ access (403), admin can read
    const failDirect = await fetch(`${baseUrl}/api/messages`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        senderId: 'CEO-001',
        receiverId: 'MISSING-777',
        subject: 'HTTP Fail',
        body: 'Trigger DLQ',
        deadLetterOnFailure: true,
      }),
    });
    expect(failDirect.status).toBe(400);

    const viewerDlq = await fetch(`${baseUrl}/api/dlq`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    expect(viewerDlq.status).toBe(403);

    const adminDlq = await fetch(`${baseUrl}/api/dlq`, { headers: authHeaders });
    expect(adminDlq.status).toBe(200);
    const dlqJson = (await adminDlq.json()) as { count: number; items: Array<{ receiver_id: string }> };
    expect(dlqJson.count).toBeGreaterThan(0);
    expect(dlqJson.items.some((d) => d.receiver_id === 'MISSING-777')).toBe(true);
  });
});
