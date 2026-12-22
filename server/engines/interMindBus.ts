import crypto from 'crypto';
import { appendAuditLog, db } from '../db.ts';

export type InterMindPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type InterMindMessageStatus = 'DELIVERED' | 'ACKNOWLEDGED' | 'VERIFIED' | 'FAILED' | 'QUEUED';

export interface InterMindMessageRow {
  id: string;
  sender_id: string;
  receiver_id: string;
  task_id: string | null;
  subject: string;
  body: string;
  report_id: string | null;
  status: string;
  protocol_json: string | null;
  sent_at: string;
  received_at: string | null;
}

export interface SendInterMindMessageInput {
  senderId: string;
  receiverId: string;
  subject: string;
  body: string;
  messageType?: string;
  taskId?: string | null;
  reportId?: string | null;
  correlationId?: string | null;
  priority?: InterMindPriority;
  payload?: Record<string, unknown>;
  evidence?: unknown[];
  confidenceLevel?: string;
  uncertaintyNotes?: string;
  requiredAction?: string;
  deadline?: string | null;
  status?: InterMindMessageStatus;
  auditRequired?: boolean;
  idempotencyKey?: string | null;
  idPrefix?: string;
  explicitMessageId?: string;
  humanActorId?: string | null;
  deadLetterOnFailure?: boolean;
  allowExternalSender?: boolean;
}

export interface SendInterMindMessageResult {
  message: InterMindMessageRow;
  deduplicated: boolean;
  payloadHash: string;
}

export class InterMindBusError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  constructor(code: string, message: string, httpStatus = 400) {
    super(message);
    this.name = 'InterMindBusError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function generateInterMindMessageId(prefix = 'MSG'): string {
  const safePrefix = prefix.replace(/[^A-Z0-9_-]/gi, '').toUpperCase().slice(0, 16) || 'MSG';
  return `${safePrefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export function sha256Canonical(data: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(data ?? null)).digest('hex');
}

export function normalizeUnitId(raw: string): string {
  return String(raw ?? '').trim().toUpperCase();
}

export function getInstitutionalUnit(unitId: string): {
  id: string;
  name_ar: string;
  name_en: string;
  status: string;
  implementation_status: string;
} | null {
  const normalized = normalizeUnitId(unitId);
  if (!normalized) return null;
  const row = db
    .prepare(
      `SELECT id, name_ar, name_en, status, implementation_status
       FROM agents
       WHERE id = ?`
    )
    .get(normalized) as
    | {
        id: string;
        name_ar: string;
        name_en: string;
        status: string;
        implementation_status: string;
      }
    | undefined;
  return row ?? null;
}

export function isValidInstitutionalUnit(unitId: string): boolean {
  return getInstitutionalUnit(unitId) !== null;
}

export function isInstitutionalUnitImplemented(unitId: string): boolean {
  const unit = getInstitutionalUnit(unitId);
  return Boolean(unit && unit.implementation_status === 'IMPLEMENTED');
}

export function recordDeadLetterMessage(params: {
  messageId?: string;
  senderId: string;
  receiverId: string;
  reason: string;
  payload: Record<string, unknown>;
  retryCount?: number;
}): { id: string; message_id: string } {
  const id = generateInterMindMessageId('DLQ');
  const messageId = params.messageId || generateInterMindMessageId('MSG-FAIL');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO dead_letter_queue (id, message_id, sender_id, receiver_id, reason, retry_count, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    messageId,
    normalizeUnitId(params.senderId) || 'UNKNOWN',
    normalizeUnitId(params.receiverId) || 'UNKNOWN',
    String(params.reason || 'Unknown delivery failure').slice(0, 500),
    Math.max(0, Math.floor(params.retryCount ?? 1)),
    JSON.stringify(params.payload ?? {}),
    now
  );
  return { id, message_id: messageId };
}

export function sendInterMindMessage(input: SendInterMindMessageInput): SendInterMindMessageResult {
  const senderId = normalizeUnitId(input.senderId);
  const receiverId = normalizeUnitId(input.receiverId);
  const subject = String(input.subject ?? '').trim();
  const body = String(input.body ?? '').trim();
  const idemKey = input.idempotencyKey ? String(input.idempotencyKey).trim() : '';

  if (!senderId || !receiverId) {
    throw new InterMindBusError('ERR_MISSING_PARTICIPANT', 'معرف المرسل والمستقبل مطلوبان لإرسال الرسالة المؤسسية.', 400);
  }
  if (!subject || !body) {
    throw new InterMindBusError('ERR_MISSING_CONTENT', 'موضوع الرسالة ومحتواها مطلوبان.', 400);
  }

  const receiverUnit = getInstitutionalUnit(receiverId);
  if (!receiverUnit) {
    if (input.deadLetterOnFailure) {
      recordDeadLetterMessage({
        messageId: input.explicitMessageId,
        senderId,
        receiverId,
        reason: `UNKNOWN_RECEIVER_UNIT: ${receiverId}`,
        payload: { subject, body, payload: input.payload ?? {}, idempotencyKey: idemKey || null },
      });
    }
    throw new InterMindBusError('ERR_UNKNOWN_RECEIVER', `الوحدة المستقبلة (${receiverId}) غير مسجلة في سجل الوحدات المؤسسية.`, 400);
  }

  if (!input.allowExternalSender && !isValidInstitutionalUnit(senderId)) {
    throw new InterMindBusError('ERR_UNKNOWN_SENDER', `الوحدة المرسلة (${senderId}) غير مسجلة في سجل الوحدات المؤسسية.`, 400);
  }

  const now = new Date().toISOString();
  const messageId = input.explicitMessageId?.trim() || generateInterMindMessageId(input.idPrefix || 'MSG');
  const status: InterMindMessageStatus = input.status ?? 'DELIVERED';
  const priority: InterMindPriority = input.priority ?? 'MEDIUM';
  const payloadObj = input.payload ?? {};
  const payloadHash = sha256Canonical({
    senderId,
    receiverId,
    subject,
    body,
    messageType: input.messageType || 'INTER_MIND_MESSAGE',
    taskId: input.taskId ?? null,
    reportId: input.reportId ?? null,
    payload: payloadObj,
  });

  const txResult = db.transaction((): SendInterMindMessageResult => {
    if (idemKey) {
      const existingKey = db
        .prepare(`SELECT resource_id FROM idempotency_keys WHERE idem_key = ?`)
        .get(idemKey) as { resource_id: string } | undefined;
      if (existingKey) {
        const existingMsg = db
          .prepare(`SELECT * FROM agent_messages WHERE id = ?`)
          .get(existingKey.resource_id) as InterMindMessageRow | undefined;
        if (existingMsg) {
          return {
            message: existingMsg,
            deduplicated: true,
            payloadHash: (() => {
              try {
                const parsed = existingMsg.protocol_json ? JSON.parse(existingMsg.protocol_json) : null;
                return typeof parsed?.payload_hash === 'string' ? parsed.payload_hash : payloadHash;
              } catch {
                return payloadHash;
              }
            })(),
          };
        }
        throw new InterMindBusError(
          'ERR_IDEMPOTENCY_CONFLICT',
          `مفتاح منع التكرار (${idemKey}) مستخدم مسبقاً لمورد آخر (${existingKey.resource_id}).`,
          409
        );
      }
      db.prepare(
        `INSERT INTO idempotency_keys (idem_key, resource_type, resource_id, created_at)
         VALUES (?, 'AGENT_MESSAGE', ?, ?)`
      ).run(idemKey, messageId, now);
    }

    // Safely validate foreign key references before inserting
    let validTaskId: string | null = null;
    if (input.taskId && String(input.taskId).trim()) {
      const t = db.prepare(`SELECT id FROM tasks WHERE id = ?`).get(String(input.taskId).trim()) as { id: string } | undefined;
      validTaskId = t?.id ?? null;
    }

    let validReportId: string | null = null;
    if (input.reportId && String(input.reportId).trim()) {
      const r = db.prepare(`SELECT id FROM agent_reports WHERE id = ?`).get(String(input.reportId).trim()) as { id: string } | undefined;
      validReportId = r?.id ?? null;
    }

    const protocolPayload = {
      message_id: messageId,
      correlation_id: input.correlationId ?? validTaskId ?? messageId,
      sender_id: senderId,
      receiver_id: receiverId,
      message_type: input.messageType || 'INTER_MIND_MESSAGE',
      priority,
      timestamp: now,
      task_id: validTaskId,
      external_task_ref: input.taskId && !validTaskId ? String(input.taskId).trim() : null,
      report_id: validReportId,
      external_report_ref: input.reportId && !validReportId ? String(input.reportId).trim() : null,
      subject,
      payload: payloadObj,
      payload_hash: payloadHash,
      evidence: input.evidence ?? [],
      confidence_level: input.confidenceLevel ?? 'STRUCTURED_CONTRACT',
      uncertainty_notes: input.uncertaintyNotes ?? '',
      required_action: input.requiredAction ?? 'ACKNOWLEDGE',
      deadline: input.deadline ?? null,
      acknowledgement_status: status,
      audit_required: input.auditRequired ?? true,
      idempotency_key: idemKey || null,
      human_actor_id: input.humanActorId ?? null,
    };

    db.prepare(
      `INSERT INTO agent_messages (
         id, sender_id, receiver_id, task_id, subject, body, report_id, status, protocol_json, sent_at, received_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      messageId,
      senderId,
      receiverId,
      validTaskId,
      subject,
      body,
      validReportId,
      status,
      JSON.stringify(protocolPayload),
      now,
      status === 'QUEUED' ? null : now
    );

    const saved = db.prepare(`SELECT * FROM agent_messages WHERE id = ?`).get(messageId) as InterMindMessageRow;
    return { message: saved, deduplicated: false, payloadHash };
  })();

  return txResult;
}

export function listInterMindMessages(filters?: {
  senderId?: string;
  receiverId?: string;
  status?: string;
  taskId?: string;
  limit?: number;
}): InterMindMessageRow[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(filters?.limit ?? 60)));
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters?.senderId?.trim()) {
    clauses.push(`sender_id = ?`);
    params.push(normalizeUnitId(filters.senderId));
  }
  if (filters?.receiverId?.trim()) {
    clauses.push(`receiver_id = ?`);
    params.push(normalizeUnitId(filters.receiverId));
  }
  if (filters?.status?.trim() && filters.status.trim().toUpperCase() !== 'ALL') {
    clauses.push(`status = ?`);
    params.push(filters.status.trim().toUpperCase());
  }
  if (filters?.taskId?.trim()) {
    clauses.push(`task_id = ?`);
    params.push(filters.taskId.trim());
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(`SELECT * FROM agent_messages ${where} ORDER BY sent_at DESC, rowid DESC LIMIT ?`)
    .all(...params, safeLimit) as InterMindMessageRow[];
}

export function acknowledgeInterMindMessage(
  messageId: string,
  actorId: string,
  options?: { note?: string; expectedReceiverId?: string }
): { message: InterMindMessageRow; alreadyAcknowledged: boolean } {
  const row = db.prepare(`SELECT * FROM agent_messages WHERE id = ?`).get(messageId) as InterMindMessageRow | undefined;
  if (!row) {
    throw new InterMindBusError('ERR_MESSAGE_NOT_FOUND', `الرسالة (${messageId}) غير موجودة.`, 404);
  }
  if (options?.expectedReceiverId && normalizeUnitId(options.expectedReceiverId) !== row.receiver_id) {
    throw new InterMindBusError(
      'ERR_RECEIVER_MISMATCH',
      `عدم تطابق هوية المستقبل: الرسالة موجهة إلى ${row.receiver_id} وليس ${normalizeUnitId(options.expectedReceiverId)}.`,
      403
    );
  }
  if (row.status === 'ACKNOWLEDGED' || row.status === 'VERIFIED') {
    return { message: row, alreadyAcknowledged: true };
  }

  const now = new Date().toISOString();
  let updatedProtocol: Record<string, unknown> = {};
  if (row.protocol_json) {
    try {
      updatedProtocol = JSON.parse(row.protocol_json) as Record<string, unknown>;
    } catch {
      updatedProtocol = {};
    }
  }
  updatedProtocol.acknowledgement_status = 'ACKNOWLEDGED';
  updatedProtocol.acknowledged_by = actorId;
  updatedProtocol.acknowledged_at = now;
  if (options?.note) {
    updatedProtocol.acknowledgement_note = options.note.slice(0, 300);
  }

  db.prepare(
    `UPDATE agent_messages
     SET status = 'ACKNOWLEDGED',
         received_at = COALESCE(received_at, ?),
         protocol_json = ?
     WHERE id = ?`
  ).run(now, JSON.stringify(updatedProtocol), messageId);

  const updated = db.prepare(`SELECT * FROM agent_messages WHERE id = ?`).get(messageId) as InterMindMessageRow;
  return { message: updated, alreadyAcknowledged: false };
}

export function listDeadLetterMessages(limit = 60): Array<{
  id: string;
  message_id: string;
  sender_id: string;
  receiver_id: string;
  reason: string;
  retry_count: number;
  payload_json: string;
  created_at: string;
}> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  return db
    .prepare(`SELECT * FROM dead_letter_queue ORDER BY created_at DESC, rowid DESC LIMIT ?`)
    .all(safeLimit) as Array<{
    id: string;
    message_id: string;
    sender_id: string;
    receiver_id: string;
    reason: string;
    retry_count: number;
    payload_json: string;
    created_at: string;
  }>;
}

export function retryDeadLetterMessage(
  dlqId: string,
  actorId: string,
  actorRole: string
): { dlqId: string; retryCount: number; message: InterMindMessageRow } {
  const dlq = db.prepare(`SELECT * FROM dead_letter_queue WHERE id = ?`).get(dlqId) as
    | {
        id: string;
        message_id: string;
        sender_id: string;
        receiver_id: string;
        reason: string;
        retry_count: number;
        payload_json: string;
      }
    | undefined;

  if (!dlq) {
    throw new InterMindBusError('ERR_DLQ_NOT_FOUND', `سجل DLQ (${dlqId}) غير موجود.`, 404);
  }

  let parsedPayload: Record<string, unknown> = {};
  try {
    parsedPayload = JSON.parse(dlq.payload_json) as Record<string, unknown>;
  } catch {
    parsedPayload = {};
  }

  if (parsedPayload.resolved === true && typeof parsedPayload.retriedMessageId === 'string') {
    const prevMsg = db
      .prepare(`SELECT * FROM agent_messages WHERE id = ?`)
      .get(parsedPayload.retriedMessageId) as InterMindMessageRow | undefined;
    if (prevMsg) {
      throw new InterMindBusError(
        'ERR_DLQ_ALREADY_RETRIED',
        `تمت إعادة إرسال رسالة DLQ (${dlqId}) مسبقاً عبر ${parsedPayload.retriedMessageId}.`,
        409
      );
    }
  }

  const receiverId = normalizeUnitId(dlq.receiver_id);
  const senderId = isValidInstitutionalUnit(dlq.sender_id) ? normalizeUnitId(dlq.sender_id) : 'CEO-001';
  if (!isValidInstitutionalUnit(receiverId)) {
    throw new InterMindBusError(
      'ERR_UNKNOWN_RECEIVER',
      `لا يمكن إعادة الإرسال: الوحدة المستقبلة (${receiverId}) غير مسجلة في agents.`,
      400
    );
  }

  const subject =
    typeof parsedPayload.subject === 'string' && parsedPayload.subject.trim()
      ? parsedPayload.subject.trim()
      : `إعادة إرسال رسالة متعثرة (${dlq.message_id})`;
  const body =
    typeof parsedPayload.body === 'string' && parsedPayload.body.trim()
      ? parsedPayload.body.trim()
      : typeof parsedPayload.prompt === 'string' && parsedPayload.prompt.trim()
        ? parsedPayload.prompt.trim()
        : JSON.stringify(parsedPayload);

  const now = new Date().toISOString();
  const nextRetry = Number(dlq.retry_count || 0) + 1;

  const sent = sendInterMindMessage({
    senderId,
    receiverId,
    subject,
    body,
    messageType: 'DLQ_RETRY',
    correlationId: dlq.message_id,
    payload: { ...parsedPayload, retriedFromDlqId: dlq.id, retryCount: nextRetry },
    idPrefix: 'MSG-RETRY',
    humanActorId: actorId,
    idempotencyKey: `DLQ-RETRY-${dlq.id}-${nextRetry}`,
  });

  const updatedPayload = {
    ...parsedPayload,
    resolved: true,
    retriedMessageId: sent.message.id,
    retriedAt: now,
    retriedBy: actorId,
  };

  db.prepare(
    `UPDATE dead_letter_queue
     SET retry_count = ?,
         reason = ?,
         payload_json = ?
     WHERE id = ?`
  ).run(nextRetry, `RETRIED_OK:${sent.message.id} | PREV: ${dlq.reason}`.slice(0, 500), JSON.stringify(updatedPayload), dlq.id);

  appendAuditLog(actorId, actorRole, 'DLQ_RETRY_SUCCESS', 'dead_letter_queue', dlq.id, {
    retriedMessageId: sent.message.id,
    receiverId,
    retryCount: nextRetry,
  });

  return { dlqId: dlq.id, retryCount: nextRetry, message: sent.message };
}
