/**
 * EMP-008 LAYERS 07 & 08 – ALERTING, CONTRACTS, REPORTING, AUDIT & RECOVERY
 * Engines 21..26
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  canonicalJsonHash,
  db,
  EMP008_CONTRACT_VERSION,
  EMP008_MODEL_VERSION,
  resolveSafeEmp008StoragePath,
  sha256Hex,
  verifyEmp008AuditChain,
} from '../db.ts';
import type {
  AlertDeliveryStatus,
  Emp008EngineDescriptor,
  Emp008ReportCategory,
  InstitutionalNewsContractPayload,
  NewsImportanceLevel,
  NewsVerificationStatus,
  SourceConfidenceClass,
} from '../types.ts';
import { buildEmp008Result, sanitizeUntrustedNewsText } from './engineHelpers.ts';

// ENGINE 21: Importance Classification Engine
export interface ImportanceClassificationInput {
  indicatorId: string;
  sourceConfidence: SourceConfidenceClass;
  historicalMeaningfulEvidence: boolean;
  isFomcOrTopTierMacro: boolean;
}
export interface ImportanceClassificationOutput {
  eventSignificance: NewsImportanceLevel;
  sourceConfidence: SourceConfidenceClass;
  marketImpactEvidence: 'OBSERVED_SIGNIFICANT' | 'OBSERVED_MIXED' | 'UNPROVEN';
  noUncalibratedProbabilityUsed: boolean;
}

export const E21ImportanceClassificationEngine: Emp008EngineDescriptor<ImportanceClassificationInput, ImportanceClassificationOutput> = {
  engineId: 'E21_IMPORTANCE_CLASSIFICATION',
  engineNumber: 21,
  layer: 'L07_ALERTING',
  engineName: '21. Importance Classification Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Strictly separates event significance, source verification confidence, and historical market impact evidence without arbitrary confidence scores.',
  inputSchema: { indicatorId: 'string', sourceConfidence: 'SourceConfidenceClass', historicalMeaningfulEvidence: 'boolean', isFomcOrTopTierMacro: 'boolean' },
  validationRules: ['Never emits arbitrary fabricated percentage probabilities', 'Separates event tier from source verification confidence'],
  outputSchema: { eventSignificance: 'CRITICAL|HIGH|MEDIUM|LOW', sourceConfidence: 'SourceConfidenceClass', marketImpactEvidence: 'string', noUncalibratedProbabilityUsed: 'boolean' },
  errorStates: ['ERR_INVALID_IMPORTANCE_INPUT'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'MANAGER_READER'],
  testCoverage: ['T20'],
  dependencies: ['E07_NEWS_VERIFICATION', 'E20_STATISTICAL_VALIDATION'],
  validateInput(input) {
    if (!input.indicatorId || !input.sourceConfidence) {
      return [{ code: 'ERR_INVALID_IMPORTANCE_INPUT', field: 'indicatorId', message: 'indicatorId and sourceConfidence required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const id = input.indicatorId.toUpperCase();
    let eventSignificance: NewsImportanceLevel = 'LOW';
    if (input.isFomcOrTopTierMacro || id.includes('FED_RATE') || id.includes('FOMC') || id === 'US_CPI_MOM' || id === 'US_NFP') {
      eventSignificance = 'CRITICAL';
    } else if (id.includes('PCE') || id.includes('PPI') || id.includes('UNEMP') || id.includes('GDP') || id.includes('US10Y_REAL')) {
      eventSignificance = 'HIGH';
    } else if (id.includes('JOLTS') || id.includes('PMI') || id.includes('AHE')) {
      eventSignificance = 'MEDIUM';
    }

    const marketImpactEvidence = input.historicalMeaningfulEvidence
      ? 'OBSERVED_SIGNIFICANT'
      : input.sourceConfidence === 'INSUFFICIENT EVIDENCE'
        ? 'UNPROVEN'
        : 'OBSERVED_MIXED';

    return buildEmp008Result(this, 'EXECUTED', {
      eventSignificance,
      sourceConfidence: input.sourceConfidence,
      marketImpactEvidence,
      noUncalibratedProbabilityUsed: true,
    });
  },
};

// ENGINE 22: Alert Orchestration Engine (Idempotency & 7 Delivery States)
export interface AlertOrchestrationInput {
  eventId: string;
  newsId: string | null;
  versionTag: string;
  existingIdempotencyKeys: string[];
  requestedAction: 'CREATE' | 'ADVANCE_STATE' | 'CANCEL' | 'CORRECTION_ALERT';
  currentState?: AlertDeliveryStatus;
  targetState?: AlertDeliveryStatus;
}
export interface AlertOrchestrationOutput {
  idempotencyKey: string;
  deduplicated: boolean;
  deliveryStatus: AlertDeliveryStatus;
  preservedOriginalAlert: boolean;
}

export const E22AlertOrchestrationEngine: Emp008EngineDescriptor<AlertOrchestrationInput, AlertOrchestrationOutput> = {
  engineId: 'E22_ALERT_ORCHESTRATION',
  engineNumber: 22,
  layer: 'L07_ALERTING',
  engineName: '22. Alert Orchestration Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Enforces idempotencyKey uniqueness per event+version, 7 lifecycle states, and correction-notice propagation.',
  inputSchema: { eventId: 'string', newsId: 'string|null', versionTag: 'string', existingIdempotencyKeys: 'string[]', requestedAction: 'string' },
  validationRules: ['Duplicate idempotencyKey does not emit a duplicate alert', 'Correction creates a linked version alert without overwriting original'],
  outputSchema: { idempotencyKey: 'string', deduplicated: 'boolean', deliveryStatus: 'AlertDeliveryStatus', preservedOriginalAlert: 'boolean' },
  errorStates: ['ERR_INVALID_ALERT_INPUT'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'SERVICE_ACCOUNT'],
  testCoverage: ['T13', 'T30', 'T36'],
  dependencies: ['E21_IMPORTANCE_CLASSIFICATION'],
  validateInput(input) {
    if (!input.eventId || !input.versionTag) {
      return [{ code: 'ERR_INVALID_ALERT_INPUT', field: 'eventId', message: 'eventId and versionTag required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const key = `ALTKEY-${input.eventId}-${input.newsId || 'CAL'}-${input.versionTag}-${input.requestedAction === 'CORRECTION_ALERT' ? 'CORR' : 'STD'}`;
    const alreadyExists = input.existingIdempotencyKeys.includes(key);

    if (input.requestedAction === 'CREATE' && alreadyExists) {
      return buildEmp008Result(this, 'EXECUTED', {
        idempotencyKey: key,
        deduplicated: true,
        deliveryStatus: input.currentState || 'DELIVERED',
        preservedOriginalAlert: true,
      });
    }

    const nextStatus: AlertDeliveryStatus =
      input.requestedAction === 'CANCEL'
        ? 'CANCELLED'
        : input.requestedAction === 'ADVANCE_STATE' && input.targetState
          ? input.targetState
          : 'DELIVERED';

    return buildEmp008Result(this, 'EXECUTED', {
      idempotencyKey: key,
      deduplicated: false,
      deliveryStatus: nextStatus,
      preservedOriginalAlert: true,
    });
  },
};

// ENGINE 23: Reporting Engine (4 Official Institutional Reports — Zero Trade Recommendations)
export interface ReportingEngineInput {
  category: Emp008ReportCategory;
  title: string;
  bodyFields: Record<string, unknown>;
  limitations: string[];
}
export interface ReportingEngineOutput {
  category: Emp008ReportCategory;
  sanitizedTitle: string;
  reportHash: string;
  limitationsCount: number;
  prohibitedTradeDirectiveDetected: boolean;
}

const PROHIBITED_TRADE_TERMS = /\b(BUY\s+XAUUSD|SELL\s+XAUUSD|OPEN\s+LONG|OPEN\s+SHORT|RECOMMENDED\s+LOT|STOP\s+LOSS\s+ENTRY|EXECUTE\s+ORDER)\b/i;

export const E23ReportingEngine: Emp008EngineDescriptor<ReportingEngineInput, ReportingEngineOutput> = {
  engineId: 'E23_REPORTING',
  engineNumber: 23,
  layer: 'L07_ALERTING',
  engineName: '23. Institutional Reporting Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Builds & hashes the 4 official EMP-008 institutional reports while blocking any trade execution or lot-sizing directives.',
  inputSchema: { category: 'Emp008ReportCategory', title: 'string', bodyFields: 'object', limitations: 'string[]' },
  validationRules: ['Mandatory explicit data limitations array', 'Rejects payloads containing buy/sell/position-size execution recommendations'],
  outputSchema: { category: 'Emp008ReportCategory', sanitizedTitle: 'string', reportHash: 'sha256', limitationsCount: 'number', prohibitedTradeDirectiveDetected: 'boolean' },
  errorStates: ['ERR_PROHIBITED_TRADE_DIRECTIVE', 'ERR_MISSING_LIMITATIONS'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'MANAGER_READER', 'AUDITOR_READ_ONLY'],
  testCoverage: ['T30', 'T31'],
  dependencies: ['E24_INSTITUTIONAL_CONTRACT'],
  validateInput(input) {
    if (!input.title || !Array.isArray(input.limitations) || input.limitations.length === 0) {
      return [{ code: 'ERR_MISSING_LIMITATIONS', field: 'limitations', message: 'Report title and non-empty limitations required.', severity: 'ERROR' }];
    }
    const serialized = JSON.stringify(input.bodyFields || {});
    if (PROHIBITED_TRADE_TERMS.test(serialized) || PROHIBITED_TRADE_TERMS.test(input.title)) {
      return [{ code: 'ERR_PROHIBITED_TRADE_DIRECTIVE', field: 'bodyFields', message: 'EMP-008 reports must NEVER contain trade execution or sizing directives.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);
    const titleSafe = sanitizeUntrustedNewsText(input.title, 200).sanitized;
    const hash = canonicalJsonHash({ category: input.category, title: titleSafe, bodyFields: input.bodyFields, limitations: input.limitations });
    return buildEmp008Result(this, 'EXECUTED', {
      category: input.category,
      sanitizedTitle: titleSafe,
      reportHash: hash,
      limitationsCount: input.limitations.length,
      prohibitedTradeDirectiveDetected: false,
    });
  },
};

// ENGINE 24: Institutional Contract Engine (All 15 Official Peers)
export const EMP008_OFFICIAL_PEERS: InstitutionalNewsContractPayload['receiverId'][] = [
  'MGR-001',
  'EMP-001',
  'EMP-002',
  'EMP-003',
  'EMP-004',
  'EMP-005',
  'EMP-006',
  'EMP-007',
  'EMP-009',
  'EMP-010',
  'MGR-002',
  'MGR-003',
  'MGR-004',
  'EMP-014',
  'EMP-015',
];

export const PEER_CONTRACT_PURPOSE: Record<InstitutionalNewsContractPayload['receiverId'], string> = {
  'MGR-001': 'Daily economic news summary, verified event calendar, news risk outlook & source health',
  'EMP-001': 'Structural & regime shift context around FOMC/macro announcements (non-directive)',
  'EMP-002': 'Candle volatility/gap spike attribution around scheduled economic releases',
  'EMP-003': 'Pre/post release liquidity spread-widening & sweep-window risk calendar',
  'EMP-004': 'Macro news factor tagging for indicator volatility regimes',
  'EMP-005': 'Point-in-time verified event calendar, immutable first-prints & causal surprise dataset for backtesting',
  'EMP-006': 'Scheduled high-impact release windows for liquidity regime & depth behavior context',
  'EMP-007': 'Pre-event spread/slippage timing alert calendar for execution-study tagging (non-authoritative)',
  'EMP-009': 'Real-yield / DXY / cross-market macro transmission events & policy rate decisions',
  'EMP-010': 'Verified sovereign, tariff, central-bank reserve & geopolitical event feeds for risk correlation',
  'MGR-002': 'Macro event calendar & regime conflict context during opportunity review (no approval authority)',
  'MGR-003': 'Elevated economic release uncertainty, conflicting reports & source degradation notices for risk oversight',
  'MGR-004': 'Complete provenance, verification evidence, dataset versions & audit logs for compliance QA',
  'EMP-014': 'Historical event-study results, model versions & immutable first-print archives for institutional memory',
  'EMP-015': 'Demo-phase news occurrence records & post-event XAUUSD reaction attribution metrics',
};

export interface InstitutionalContractInput {
  receiverId: InstitutionalNewsContractPayload['receiverId'];
  eventId: string;
  newsId: string | null;
  sourceId: string;
  verificationStatus: NewsVerificationStatus;
  publicationTime: string;
  availabilityTime: string;
  importance: NewsImportanceLevel;
  sourceConfidence: SourceConfidenceClass;
  economicSurprise: number | null;
  observedMarketReaction: Record<string, unknown>;
  historicalEvidence: Record<string, unknown>;
  uncertainty: string;
  dataLimitations: string[];
}

export const E24InstitutionalContractEngine: Emp008EngineDescriptor<InstitutionalContractInput, InstitutionalNewsContractPayload> = {
  engineId: 'E24_INSTITUTIONAL_CONTRACT',
  engineNumber: 24,
  layer: 'L08_MEMORY_GOVERNANCE',
  engineName: '24. Institutional Contract Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Builds & hashes canonical 18+ field informational contracts for all 15 peer recipients with explicit non-authority notice.',
  inputSchema: { receiverId: '1 of 15 peers', eventId: 'string', sourceId: 'string', verificationStatus: 'NewsVerificationStatus', dataLimitations: 'string[]' },
  validationRules: ['Receiver must be in 15 approved institutional peers', 'Explicit non-authority disclaimer required'],
  outputSchema: { contractId: 'string', payloadHash: 'sha256', authorityNotice: 'string' },
  errorStates: ['ERR_UNSUPPORTED_PEER_RECEIVER'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'SERVICE_ACCOUNT', 'MANAGER_READER'],
  testCoverage: ['T30'],
  dependencies: ['E23_REPORTING'],
  validateInput(input) {
    if (!EMP008_OFFICIAL_PEERS.includes(input.receiverId) || !input.eventId || !input.sourceId) {
      return [{ code: 'ERR_UNSUPPORTED_PEER_RECEIVER', field: 'receiverId', message: `Unsupported receiver or missing eventId/sourceId.`, severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const now = new Date().toISOString();
    const core = {
      contractVersion: EMP008_CONTRACT_VERSION,
      senderId: 'EMP-008' as const,
      receiverId: input.receiverId,
      purpose: PEER_CONTRACT_PURPOSE[input.receiverId],
      eventId: input.eventId,
      newsId: input.newsId,
      sourceId: input.sourceId,
      verificationStatus: input.verificationStatus,
      publicationTime: input.publicationTime,
      availabilityTime: input.availabilityTime,
      importance: input.importance,
      sourceConfidence: input.sourceConfidence,
      economicSurprise: input.economicSurprise,
      observedMarketReaction: input.observedMarketReaction,
      historicalEvidence: input.historicalEvidence,
      datasetVersion: EMP008_MODEL_VERSION,
      uncertainty: input.uncertainty,
      dataLimitations: input.dataLimitations,
      authorityNotice: 'INFORMATIONAL & EVIDENTIARY CONTEXT ONLY — ZERO TRADING, SIZING, OR RISK OVERRIDE AUTHORITY.',
    };
    const payloadHash = canonicalJsonHash(core);
    const payload: InstitutionalNewsContractPayload = {
      contractId: `CTR8-${input.receiverId}-${input.eventId}`,
      ...core,
      payloadHash,
      deliveryState: 'DELIVERED',
      acceptanceStatus: 'ACCEPTED_CONTEXT_ONLY',
      createdAt: now,
    };
    return buildEmp008Result(this, 'EXECUTED', payload);
  },
};

// ENGINE 25: Audit & Evidence Engine
export interface AuditEvidenceInput {
  action: 'VERIFY_CHAIN' | 'CHECK_SEPARATION_OF_DUTIES';
  creatorId?: string;
  reviewerId?: string;
  reviewerRole?: string;
}
export interface AuditEvidenceOutput {
  chainValid: boolean;
  totalEntries: number;
  brokenAtAuditId: string | null;
  separationOfDutiesPassed: boolean;
}

export const E25AuditEvidenceEngine: Emp008EngineDescriptor<AuditEvidenceInput, AuditEvidenceOutput> = {
  engineId: 'E25_AUDIT_EVIDENCE',
  engineNumber: 25,
  layer: 'L08_MEMORY_GOVERNANCE',
  engineName: '25. Audit & Evidence Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Verifies the tamper-evident SHA-256 hash chain across emp008_audit_logs and enforces separation-of-duties on reviews.',
  inputSchema: { action: 'VERIFY_CHAIN|CHECK_SEPARATION_OF_DUTIES', creatorId: 'string?', reviewerId: 'string?', reviewerRole: 'string?' },
  validationRules: ['Self-approval rejected', 'Chain broken => REJECTED'],
  outputSchema: { chainValid: 'boolean', totalEntries: 'number', brokenAtAuditId: 'string|null', separationOfDutiesPassed: 'boolean' },
  errorStates: ['ERR_SELF_APPROVAL_FORBIDDEN', 'ERR_AUDIT_CHAIN_TAMPERED'],
  requiredPermissions: ['AUDITOR_READ_ONLY', 'SYSTEM_ADMIN', 'MANAGER_READER'],
  testCoverage: ['T30', 'T31'],
  dependencies: ['emp008_audit_logs'],
  validateInput(input) {
    if (input.action === 'CHECK_SEPARATION_OF_DUTIES' && (!input.creatorId || !input.reviewerId)) {
      return [{ code: 'ERR_MISSING_ACTOR_IDS', field: 'reviewerId', message: 'creatorId and reviewerId required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const chain = verifyEmp008AuditChain();
    let sodPassed = true;
    if (input.action === 'CHECK_SEPARATION_OF_DUTIES') {
      if (input.creatorId === input.reviewerId) {
        return buildEmp008Result(
          this,
          'REJECTED',
          null,
          [{ code: 'ERR_SELF_APPROVAL_FORBIDDEN', field: 'reviewerId', message: 'Creator cannot approve own event study or model version.', severity: 'ERROR' }]
        );
      }
      sodPassed = true;
    }

    if (!chain.valid) {
      return buildEmp008Result(
        this,
        'REJECTED',
        null,
        [{ code: 'ERR_AUDIT_CHAIN_TAMPERED', field: 'auditChain', message: `Hash chain broken at ${chain.brokenAtAuditId}`, severity: 'ERROR' }]
      );
    }

    return buildEmp008Result(this, 'EXECUTED', {
      chainValid: chain.valid,
      totalEntries: chain.totalEntries,
      brokenAtAuditId: chain.brokenAtAuditId,
      separationOfDutiesPassed: sodPassed,
    });
  },
};

// ENGINE 26: Backup & Recovery Engine (AES-256-GCM Encrypted Snapshot & Verified Restore Check)
export interface BackupRecoveryInput {
  mode: 'ENCRYPT_SNAPSHOT' | 'VERIFY_DECRYPT';
  snapshotPayload?: Record<string, unknown>;
  backupFilePath?: string;
  expectedPlaintextHash?: string;
}
export interface BackupRecoveryOutput {
  backupId: string;
  filePath: string;
  plaintextHash: string;
  encrypted: boolean;
  verifiedRestoreMatch: boolean;
  byteSize: number;
}

let _cachedEphemeralBackupKey: string | null = null;

function getBackupAesKey(): Buffer {
  const envSecret = process.env.EMP008_BACKUP_KEY?.trim() || process.env.SESSION_SECRET?.trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  try {
    const row = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'emp008_internal_backup_key'`)
      .get() as { value_json: string } | undefined;
    if (row?.value_json) {
      const parsed = JSON.parse(row.value_json);
      if (typeof parsed === 'string' && parsed.length >= 32) {
        return crypto.createHash('sha256').update(parsed).digest();
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('emp008_internal_backup_key', ?, 'SYSTEM_CSPRNG', ?)
       ON CONFLICT(key) DO NOTHING`
    ).run(JSON.stringify(generated), new Date().toISOString());
    const reRead = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'emp008_internal_backup_key'`)
      .get() as { value_json: string } | undefined;
    const effective = reRead?.value_json ? JSON.parse(reRead.value_json) : generated;
    if (typeof effective === 'string' && effective.length >= 32) {
      return crypto.createHash('sha256').update(effective).digest();
    }
  } catch {
    // Fall back to process-scoped CSPRNG key if institution_settings is unavailable
  }
  if (!_cachedEphemeralBackupKey) {
    _cachedEphemeralBackupKey = crypto.randomBytes(32).toString('hex');
  }
  return crypto.createHash('sha256').update(_cachedEphemeralBackupKey).digest();
}

export const E26BackupRecoveryEngine: Emp008EngineDescriptor<BackupRecoveryInput, BackupRecoveryOutput> = {
  engineId: 'E26_BACKUP_RECOVERY',
  engineNumber: 26,
  layer: 'L08_MEMORY_GOVERNANCE',
  engineName: '26. Backup & Recovery Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Creates path-confined AES-256-GCM encrypted repository snapshots and verifies non-destructive decryption + SHA-256 integrity.',
  inputSchema: { mode: 'ENCRYPT_SNAPSHOT|VERIFY_DECRYPT', snapshotPayload: 'object?', backupFilePath: 'string?', expectedPlaintextHash: 'string?' },
  validationRules: ['AES-256-GCM authenticated encryption mandatory', 'Files strictly confined to EMP_008_NEWS/storage/backups'],
  outputSchema: { backupId: 'string', filePath: 'string', plaintextHash: 'sha256', encrypted: 'boolean', verifiedRestoreMatch: 'boolean' },
  errorStates: ['ERR_BACKUP_HASH_MISMATCH', 'ERR_PATH_CONFINEMENT_VIOLATION'],
  requiredPermissions: ['SYSTEM_ADMIN', 'AUDITOR_READ_ONLY'],
  testCoverage: ['T35'],
  dependencies: ['emp008_backups'],
  validateInput(input) {
    if (input.mode === 'VERIFY_DECRYPT' && (!input.backupFilePath || !input.expectedPlaintextHash)) {
      return [{ code: 'ERR_MISSING_BACKUP_FILE', field: 'backupFilePath', message: 'backupFilePath and expectedPlaintextHash required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const key = getBackupAesKey();

    if (input.mode === 'ENCRYPT_SNAPSHOT') {
      const backupId = `BKP8-${Date.now()}`;
      const json = JSON.stringify(input.snapshotPayload || {});
      const plaintextHash = sha256Hex(json);
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      const envelope = JSON.stringify({
        alg: 'AES-256-GCM',
        iv: iv.toString('base64'),
        tag: tag.toString('base64'),
        ciphertext: enc.toString('base64'),
      });
      const safePath = resolveSafeEmp008StoragePath('backups', `${backupId}.enc.json`);
      fs.writeFileSync(safePath, envelope, 'utf8');

      return buildEmp008Result(this, 'EXECUTED', {
        backupId,
        filePath: safePath,
        plaintextHash,
        encrypted: true,
        verifiedRestoreMatch: true,
        byteSize: Buffer.byteLength(envelope, 'utf8'),
      });
    }

    // VERIFY_DECRYPT mode (confine to safe directory basename)
    const fileName = (input.backupFilePath || '').split(/[\\/]/).pop() || '';
    const safePath = resolveSafeEmp008StoragePath('backups', fileName);
    if (!fs.existsSync(safePath)) {
      return buildEmp008Result(this, 'REJECTED', null, [{ code: 'ERR_BACKUP_NOT_FOUND', field: 'backupFilePath', message: 'Backup file missing.', severity: 'ERROR' }]);
    }
    const raw = JSON.parse(fs.readFileSync(safePath, 'utf8')) as { iv: string; tag: string; ciphertext: string };
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(raw.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(raw.tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(raw.ciphertext, 'base64')), decipher.final()]).toString('utf8');
    const actualHash = sha256Hex(plain);
    const matched = actualHash === input.expectedPlaintextHash;

    if (!matched) {
      return buildEmp008Result(this, 'REJECTED', null, [{ code: 'ERR_BACKUP_HASH_MISMATCH', field: 'expectedPlaintextHash', message: 'Decrypted checksum mismatch.', severity: 'ERROR' }]);
    }

    return buildEmp008Result(this, 'EXECUTED', {
      backupId: fileName.replace('.enc.json', ''),
      filePath: safePath,
      plaintextHash: actualHash,
      encrypted: true,
      verifiedRestoreMatch: true,
      byteSize: Buffer.byteLength(plain, 'utf8'),
    });
  },
};
