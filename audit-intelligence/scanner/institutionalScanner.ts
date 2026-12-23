import crypto from 'crypto';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type {
  AuditEntityReport,
  AuditEvidence,
  AuditEvidenceStatus,
  AuditPriority,
  AuditRunSummary,
  CapabilityCheck,
  DataSourceAuditEntry,
  DependencyEdge,
  EngineeringReport,
  EnvVarAuditEntry,
  FileInspectionSummary,
  InstitutionalAuditSnapshot,
  ReadinessBreakdown,
  RequirementCategory,
  RequirementItem,
  RootCauseFinding,
  ScanMode,
  SelfAuditReport,
} from '../types.ts';
import {
  AUDIT_DB_PATH,
  getCachedFileInspection,
  persistAuditSnapshot,
  saveFileInspectionCache,
  verifyOrInitializeProtectionBaseline,
} from '../db/auditStore.ts';
import {
  ENV_VAR_CATALOG,
  INFRASTRUCTURE_FILES,
  PROTECTED_SYSTEMS_CATALOG,
  UNIT_CATALOG,
} from '../registry/institutionCatalog.ts';
import { checkEnvPresenceOnly, redactSecrets } from './secretGuard.ts';

interface VerifiedTestRecord {
  executedAt: string;
  runner: string;
  passed: number;
  failed: number;
  total: number;
  fileHashes: Record<string, string>;
}

let cachedVerifiedTestManifest: Record<string, VerifiedTestRecord> | null = null;

function loadVerifiedTestManifest(): Record<string, VerifiedTestRecord> {
  if (cachedVerifiedTestManifest) return cachedVerifiedTestManifest;
  const manifestPath = path.resolve(process.cwd(), 'audit-intelligence', 'registry', 'verifiedTestResults.json');
  try {
    if (fs.existsSync(manifestPath)) {
      cachedVerifiedTestManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, VerifiedTestRecord>;
      return cachedVerifiedTestManifest;
    }
  } catch {
    // ignore malformed manifest
  }
  cachedVerifiedTestManifest = {};
  return cachedVerifiedTestManifest;
}

function getVerifiedTestEvidence(
  entityId: string,
  existingTests: string[]
): { verified: true; record: VerifiedTestRecord } | { verified: false; reason: string } {
  const manifest = loadVerifiedTestManifest();
  const record = manifest[entityId];
  if (!record) {
    return { verified: false, reason: 'No recorded test execution result exists for this entity yet.' };
  }
  if (record.failed > 0 || record.passed <= 0 || record.total < record.passed) {
    return { verified: false, reason: `Recorded test run is not clean green (passed=${record.passed}, failed=${record.failed}).` };
  }
  for (const relPath of existingTests) {
    const expectedHash = record.fileHashes?.[relPath];
    if (!expectedHash) {
      return { verified: false, reason: `Test file ${relPath} is missing from the executed test manifest.` };
    }
    const abs = path.resolve(process.cwd(), relPath);
    if (!fs.existsSync(abs)) {
      return { verified: false, reason: `Test file ${relPath} no longer exists on disk.` };
    }
    const actualHash = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
    if (actualHash !== expectedHash) {
      return { verified: false, reason: `Test file ${relPath} changed since last recorded execution (${record.executedAt}).` };
    }
  }
  return { verified: true, record };
}

function getOperationalDbPath(): string {
  const custom = process.env.SUPREME_GOLD_DB_PATH?.trim();
  if (custom) return path.resolve(custom);
  return path.resolve(process.cwd(), 'data', 'supreme_gold.db');
}

function resolveFileList(relativePath: string, maxFiles = 40): string[] {
  const abs = path.resolve(process.cwd(), relativePath);
  if (!fs.existsSync(abs)) return [];
  const stat = fs.statSync(abs);
  if (stat.isFile()) return [relativePath];
  if (!stat.isDirectory()) return [];

  const collected: string[] = [];
  const walk = (dir: string) => {
    if (collected.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (collected.length >= maxFiles) return;
      if (['node_modules', 'dist', '.git', '__pycache__', 'venv', '.venv'].includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(ts|tsx|py|sql|json|yaml|yml|rules|html)$/.test(entry.name)) {
        collected.push(path.relative(process.cwd(), full).replace(/\\/g, '/'));
      }
    }
  };
  walk(abs);
  return collected.sort();
}

/**
 * Context-aware detector for genuine unfinished-code PLACEHOLDER stubs.
 * Explicitly excludes:
 * - HTML/JSX input/textarea `placeholder=` attributes & CSV hint examples
 * - CSS/Tailwind `placeholder-*`, `placeholder:*`, `::placeholder` utilities
 * - Comments (single-line, block, JSX, SQL)
 * - Identifier/property names like `navSearchPlaceholder` or `isDefaultPlaceholder`
 * - Defensive SQL exclusions (`NOT LIKE '%PLACEHOLDER%'`, `!= 'PLACEHOLDER'`, etc.)
 * - Defensive JS/TS validation guards checking for placeholder strings
 */
export function detectPlaceholderStubLines(content: string): string[] {
  if (!/placeholder/i.test(content)) return [];

  const matchedLines: string[] = [];
  const lines = content.split(/\r?\n/);
  let inBlockComment = false;

  const realPlaceholderStubPatterns: RegExp[] = [
    /\bPLACEHOLDER_(?:IMPLEMENTATION|STUB|ONLY|DATA|RESPONSE|LOGIC|FUNCTION|VALUE_TODO|CODE|BODY|RESULT)\b/i,
    /\bSTUB_PLACEHOLDER\b/i,
    /\bthrow\s+new\s+\w*Error\s*\([^)]*\bplaceholder\b/i,
    /\b(?:status|state|mode|reason|implementation|result|payload|response)\s*[:=]\s*['"`]\s*placeholder(?:[_-\s]|['"`])/i,
    /\breturn\s+(?:['"`]\s*placeholder\b|\{[^}]*\bplaceholder\b)/i,
    /\b(?:res|reply)\.(?:status\(\d+\)\.)?json\s*\([^)]*['"`][^'"`]*\bplaceholder\b/i,
  ];

  const excludedContextPatterns: RegExp[] = [
    // HTML/JSX attribute placeholder="..." / placeholder='...' / placeholder={...}
    /\bplaceholder\s*=\s*(?:["'`]|\{)/i,
    // CSS/Tailwind classes or pseudo-elements
    /(?:^|[\s"'`])placeholder[-:][a-zA-Z0-9#[\]/.%_-]+/i,
    /::placeholder\b/i,
    // Defensive SQL filters rejecting placeholder rows
    /\bNOT\s+LIKE\s+['"]%PLACEHOLDER%['"]/i,
    /(?:!=|<>|\bNOT\s+IN\s*\()\s*['"`]PLACEHOLDER['"`]/i,
    // Defensive JS/TS validation or detection guards / regex checks
    /\/[^/\n]*placeholder[^/\n]*\/[gimsuy]*\.(?:test|exec|match)\b/i,
    /\b(?:match|test|includes|indexOf|startsWith|endsWith)\s*\(\s*['"`]%?PLACEHOLDER%?['"`]/i,
    /\b(?:isDefaultPlaceholder|isPlaceholder|looksPlaceholder|PLACEHOLDER_VALUE|hasPlaceholder)\b/,
    // Scanner's own marker label / error message references
    /\[\s*['"]PLACEHOLDER['"]\s*,/,
    /['"`]PLACEHOLDER['"`]\s*\|\s*/,
    /stubOrBlockedMarkers\.push\(\s*['"]PLACEHOLDER['"]\s*\)/,
  ];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (inBlockComment) {
      if (trimmed.includes('*/')) inBlockComment = false;
      continue;
    }
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlockComment = true;
      continue;
    }
    if (
      !trimmed ||
      trimmed.startsWith('//') ||
      trimmed.startsWith('{/*') ||
      trimmed.startsWith('*') ||
      trimmed.startsWith('--')
    ) {
      continue;
    }

    // Strip trailing inline line comment before matching code
    const codeOnly = rawLine.replace(/\/\/.*$/, '');
    if (!/placeholder/i.test(codeOnly)) continue;

    if (excludedContextPatterns.some((rx) => rx.test(codeOnly))) continue;

    if (realPlaceholderStubPatterns.some((rx) => rx.test(codeOnly))) {
      matchedLines.push(trimmed);
    }
  }

  return matchedLines;
}

function inspectFileReadOnly(
  relPath: string,
  mode: ScanMode,
  nowIso: string
): { summary: FileInspectionSummary; contentPreview: string | null } {
  const abs = path.resolve(process.cwd(), relPath);
  if (!fs.existsSync(abs)) {
    return {
      summary: {
        path: relPath,
        exists: false,
        sizeBytes: 0,
        linesCount: 0,
        sha256: null,
        mtimeMs: 0,
        exportedSymbols: [],
        envVarsReferenced: [],
        todoMarkersCount: 0,
        stubOrBlockedMarkers: [],
        fromCache: false,
        lastScannedAt: nowIso,
      },
      contentPreview: null,
    };
  }

  const stat = fs.statSync(abs);
  if (mode === 'QUICK') {
    const cached = getCachedFileInspection(relPath, stat.mtimeMs, stat.size);
    if (cached) {
      return { summary: cached, contentPreview: null };
    }
  }

  const content = fs.readFileSync(abs, 'utf8');
  const sha256 = crypto.createHash('sha256').update(content).digest('hex');
  const lines = content.split(/\r?\n/);

  const exportedSymbols: string[] = [];
  const exportRegex = /\bexport\s+(?:async\s+)?(?:function|class|const|interface|type|enum)\s+([A-Za-z0-9_]+)/g;
  let m: RegExpExecArray | null;
  while ((m = exportRegex.exec(content)) !== null) {
    if (exportedSymbols.length < 30 && !exportedSymbols.includes(m[1])) {
      exportedSymbols.push(m[1]);
    }
  }

  const envVarsReferenced: string[] = [];
  const envRegex = /process\.env\.([A-Z][A-Z0-9_]*)/g;
  while ((m = envRegex.exec(content)) !== null) {
    if (!envVarsReferenced.includes(m[1])) {
      envVarsReferenced.push(m[1]);
    }
  }

  const todoMatches = content.match(/\b(TODO|FIXME|HACK|XXX)\b/g);
  const todoMarkersCount = todoMatches ? todoMatches.length : 0;

  const stubOrBlockedMarkers: string[] = [];
  const checks: Array<[string, RegExp]> = [
    ['NOT_IMPLEMENTED', /NOT_IMPLEMENTED/],
    ['AWAITING_PEER_BUILD', /AWAITING_PEER_BUILD/],
    ['UNBUILT_PEER', /UNBUILT_PEER/],
    ['HARDCODED_MOCK', /\bMOCK_ONLY\b|\bSYNTHETIC_ONLY\b/],
  ];
  for (const [label, regex] of checks) {
    if (regex.test(content)) stubOrBlockedMarkers.push(label);
  }
  if (detectPlaceholderStubLines(content).length > 0) {
    stubOrBlockedMarkers.push('PLACEHOLDER');
  }

  const summary: FileInspectionSummary = {
    path: relPath,
    exists: true,
    sizeBytes: stat.size,
    linesCount: lines.length,
    sha256,
    mtimeMs: stat.mtimeMs,
    exportedSymbols,
    envVarsReferenced,
    todoMarkersCount,
    stubOrBlockedMarkers,
    fromCache: false,
    lastScannedAt: nowIso,
  };
  saveFileInspectionCache(summary);
  return { summary, contentPreview: content.slice(0, 6000) };
}

function mapRawConnectionStatus(raw: string | null | undefined): AuditEvidenceStatus {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return 'UNKNOWN';
  if (['LIVE', 'CONNECTED', 'HEALTHY', 'VERIFIED', 'PASS', 'PASSED'].includes(s)) return 'CONNECTED';
  if (['CONNECTED_LOCAL', 'IMPLEMENTED_LOCAL_UNVALIDATED', 'LOCAL_ONLY'].includes(s)) return 'PARTIAL';
  if (['STANDBY', 'API_DOCUMENTED', 'ACCESS_PENDING', 'CONFIGURED_AWAITING_AUTH_FETCH'].includes(s)) return 'PARTIAL';
  if (['DEGRADED', 'WARNING'].includes(s)) return 'DEGRADED';
  if (['BLOCKED', 'SUSPENDED'].includes(s)) return 'BLOCKED';
  if (['FAILED', 'ERROR', 'DISCONNECTED'].includes(s)) return 'FAILED';
  if (['NOT_CONNECTED', 'MISSING_KEY', 'MISSING', 'OFFLINE'].includes(s)) return 'MISSING';
  return 'UNKNOWN';
}

export function computeReadinessFromChecks(checks: CapabilityCheck[]): ReadinessBreakdown {
  const weightMap: Record<AuditEvidenceStatus, number> = {
    VERIFIED: 1.0,
    FUNCTIONAL: 0.85,
    CONNECTED: 0.75,
    PARTIAL: 0.45,
    DEGRADED: 0.35,
    PRESENT: 0.25,
    FAILED: 0,
    MISSING: 0,
    BLOCKED: 0,
    UNKNOWN: 0,
  };

  let functionalCount = 0;
  let partialCount = 0;
  let failedCount = 0;
  let missingCount = 0;
  let blockedCount = 0;
  let unknownCount = 0;
  let verifiedCount = 0;
  let weightedSum = 0;
  let weightDenom = 0;
  let evaluatedChecks = 0;

  for (const c of checks) {
    if (c.status === 'VERIFIED') verifiedCount++;
    else if (c.status === 'FUNCTIONAL' || c.status === 'CONNECTED') functionalCount++;
    else if (c.status === 'PARTIAL' || c.status === 'DEGRADED' || c.status === 'PRESENT') partialCount++;
    else if (c.status === 'FAILED') failedCount++;
    else if (c.status === 'MISSING') missingCount++;
    else if (c.status === 'BLOCKED') blockedCount++;
    else unknownCount++;

    if (c.status !== 'UNKNOWN') {
      evaluatedChecks++;
      weightedSum += weightMap[c.status] * c.weight;
      weightDenom += c.weight;
    }
  }

  if (evaluatedChecks < 3 || weightDenom === 0) {
    return {
      scorePct: null,
      statusLabel: 'NOT_ENOUGH_EVIDENCE',
      formulaDescription: 'مطلوب 3 فحوصات موثقة غير مجهولة (non-UNKNOWN) على الأقل لحساب نسبة جاهزية عادلة.',
      totalChecks: checks.length,
      evaluatedChecks,
      functionalCount,
      partialCount,
      failedCount,
      missingCount,
      blockedCount,
      unknownCount,
      verifiedCount,
    };
  }

  const scorePct = Math.round((weightedSum / weightDenom) * 100);
  const statusLabel: ReadinessBreakdown['statusLabel'] =
    scorePct >= 80 && failedCount === 0 && blockedCount === 0
      ? 'READY'
      : scorePct >= 45
        ? 'PARTIAL'
        : 'CRITICAL_GAPS';

  return {
    scorePct,
    statusLabel,
    formulaDescription:
      'متوسط مرجح للأدلة الفعلية فقط: VERIFIED=100% · FUNCTIONAL=85% · CONNECTED=75% · PARTIAL=45% · DEGRADED=35% · PRESENT=25% · FAILED/MISSING/BLOCKED=0% (يُستبعد UNKNOWN من المقام).',
    totalChecks: checks.length,
    evaluatedChecks,
    functionalCount,
    partialCount,
    failedCount,
    missingCount,
    blockedCount,
    unknownCount,
    verifiedCount,
  };
}

function summarizeOverallStatus(checks: CapabilityCheck[]): AuditEvidenceStatus {
  if (checks.length === 0) return 'UNKNOWN';
  const hasFailed = checks.some((c) => c.status === 'FAILED');
  const hasBlocked = checks.some((c) => c.status === 'BLOCKED');
  const hasMissing = checks.some((c) => c.status === 'MISSING');
  const hasPartial = checks.some((c) => c.status === 'PARTIAL' || c.status === 'DEGRADED' || c.status === 'PRESENT');
  const allVerified = checks.every((c) => c.status === 'VERIFIED' || c.status === 'FUNCTIONAL' || c.status === 'CONNECTED');

  if (hasFailed) return 'DEGRADED';
  if (allVerified) return 'VERIFIED';
  if (hasBlocked && !hasPartial) return 'BLOCKED';
  if (hasPartial || hasMissing || hasBlocked) return 'PARTIAL';
  return 'UNKNOWN';
}

export function runInstitutionalAuditScan(mode: ScanMode = 'QUICK'): InstitutionalAuditSnapshot {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const runId = `AUD-${mode}-${startedMs}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  let filesReusedFromCache = 0;
  let filesFreshlyScanned = 0;
  const unaccessibleSystems: Array<{ target: string; reasonAr: string }> = [];

  const scanFileTracked = (relPath: string) => {
    const res = inspectFileReadOnly(relPath, mode, startedAt);
    if (res.summary.exists) {
      if (res.summary.fromCache) filesReusedFromCache++;
      else filesFreshlyScanned++;
    }
    return res;
  };

  // Open operational SQLite strictly READ-ONLY
  const opDbPath = getOperationalDbPath();
  let opDb: Database.Database | null = null;
  let sqliteReadOnlyVerified = false;
  let allTables: string[] = [];
  let dbFileSizeBytes = 0;
  let dbJournalMode = 'UNKNOWN';
  let dbIndexesCount = 0;

  let agentsMap = new Map<string, Record<string, unknown>>();
  let connectivityRows: Array<Record<string, unknown>> = [];
  let emp009Sources: Array<Record<string, unknown>> = [];
  let emp008Sources: Array<Record<string, unknown>> = [];
  let emp004Sources: Array<Record<string, unknown>> = [];
  let emp004Integrations: Array<Record<string, unknown>> = [];
  let messagesByPair = new Map<string, number>();
  let totalAgentMessages = 0;
  let totalDlq = 0;
  let totalTasks = 0;
  let recentErrorRegistryCount = 0;
  let recentSysErrors: Array<Record<string, unknown>> = [];
  let emp009BlockedPeers: Array<{ peer_id: string; delivery_status: string; summary: string }> = [];
  let emp001TestsSummary: { total: number; passed: number; failed: number; notRun: number } | null = null;
  let emp001GatesSummary: { total: number; passed: number; limited: number; blocked: number; failed: number } | null = null;

  try {
    if (fs.existsSync(opDbPath)) {
      dbFileSizeBytes = fs.statSync(opDbPath).size;
      opDb = new Database(opDbPath, { readonly: true, fileMustExist: true });
      sqliteReadOnlyVerified = opDb.readonly === true;
      allTables = (
        opDb.prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`).all() as Array<{ name: string }>
      ).map((r) => r.name);
      const jmRow = opDb.pragma('journal_mode') as Array<{ journal_mode: string }>;
      dbJournalMode = jmRow?.[0]?.journal_mode || 'UNKNOWN';
      const idxRow = opDb.prepare(`SELECT COUNT(*) AS c FROM sqlite_master WHERE type='index'`).get() as { c: number };
      dbIndexesCount = idxRow?.c ?? 0;

      if (allTables.includes('agents')) {
        const rows = opDb.prepare(`SELECT * FROM agents ORDER BY id`).all() as Array<Record<string, unknown>>;
        for (const r of rows) {
          agentsMap.set(String(r.id), r);
        }
      }
      if (allTables.includes('connectivity_checks')) {
        connectivityRows = opDb.prepare(`SELECT * FROM connectivity_checks ORDER BY service_key`).all() as Array<Record<string, unknown>>;
      }
      if (allTables.includes('emp009_sources')) {
        emp009Sources = opDb.prepare(`SELECT * FROM emp009_sources ORDER BY source_id`).all() as Array<Record<string, unknown>>;
      }
      if (allTables.includes('emp008_news_sources')) {
        emp008Sources = opDb.prepare(`SELECT * FROM emp008_news_sources ORDER BY provider_id`).all() as Array<Record<string, unknown>>;
      }
      if (allTables.includes('emp004_sources')) {
        emp004Sources = opDb.prepare(`SELECT * FROM emp004_sources ORDER BY source_id`).all() as Array<Record<string, unknown>>;
      }
      if (allTables.includes('emp004_integrations')) {
        emp004Integrations = opDb.prepare(`SELECT * FROM emp004_integrations ORDER BY consumer_id`).all() as Array<Record<string, unknown>>;
      }
      if (allTables.includes('agent_messages')) {
        totalAgentMessages = (opDb.prepare(`SELECT COUNT(*) AS c FROM agent_messages`).get() as { c: number }).c;
        const pairs = opDb
          .prepare(`SELECT sender_id, receiver_id, COUNT(*) AS c FROM agent_messages GROUP BY sender_id, receiver_id`)
          .all() as Array<{ sender_id: string; receiver_id: string; c: number }>;
        for (const p of pairs) {
          messagesByPair.set(`${p.sender_id}->${p.receiver_id}`, p.c);
        }
      }
      if (allTables.includes('dead_letter_queue')) {
        totalDlq = (opDb.prepare(`SELECT COUNT(*) AS c FROM dead_letter_queue`).get() as { c: number }).c;
      }
      if (allTables.includes('tasks')) {
        totalTasks = (opDb.prepare(`SELECT COUNT(*) AS c FROM tasks`).get() as { c: number }).c;
      }
      if (allTables.includes('error_registry')) {
        recentErrorRegistryCount = (opDb.prepare(`SELECT COUNT(*) AS c FROM error_registry`).get() as { c: number }).c;
      }
      if (allTables.includes('system_events')) {
        recentSysErrors = opDb
          .prepare(`SELECT severity, category, title, details, created_at FROM system_events WHERE severity IN ('HIGH','CRITICAL','ERROR') ORDER BY created_at DESC LIMIT 15`)
          .all() as Array<Record<string, unknown>>;
      }
      if (allTables.includes('emp009_integration_messages')) {
        emp009BlockedPeers = opDb
          .prepare(
            `SELECT m.peer_id, m.delivery_status, m.summary
             FROM emp009_integration_messages m
             INNER JOIN (
               SELECT peer_id, MAX(created_at) AS max_ts
               FROM emp009_integration_messages
               GROUP BY peer_id
             ) latest ON latest.peer_id = m.peer_id AND latest.max_ts = m.created_at
             WHERE m.delivery_status = 'BLOCKED'
             ORDER BY m.created_at DESC LIMIT 20`
          )
          .all() as Array<{ peer_id: string; delivery_status: string; summary: string }>;
      }
      if (allTables.includes('emp001_tests')) {
        const tRows = opDb.prepare(`SELECT status FROM emp001_tests`).all() as Array<{ status: string }>;
        emp001TestsSummary = {
          total: tRows.length,
          passed: tRows.filter((r) => r.status === 'PASSED').length,
          failed: tRows.filter((r) => r.status === 'FAILED').length,
          notRun: tRows.filter((r) => r.status === 'NOT RUN' || r.status === 'NOT_RUN').length,
        };
      }
      if (allTables.includes('emp001_gates')) {
        const gRows = opDb.prepare(`SELECT status FROM emp001_gates`).all() as Array<{ status: string }>;
        emp001GatesSummary = {
          total: gRows.length,
          passed: gRows.filter((r) => r.status === 'PASSED').length,
          limited: gRows.filter((r) => r.status === 'PASSED_WITH_LIMITATIONS').length,
          blocked: gRows.filter((r) => r.status === 'BLOCKED').length,
          failed: gRows.filter((r) => r.status === 'FAILED').length,
        };
      }
    } else {
      unaccessibleSystems.push({
        target: opDbPath,
        reasonAr: 'ملف قاعدة البيانات التشغيلية SQLite غير موجود في المسار المتوقع.',
      });
    }
  } catch (err) {
    unaccessibleSystems.push({
      target: 'SQLite Operational DB',
      reasonAr: `تعذر فتح قاعدة البيانات بوضع القراءة فقط: ${redactSecrets(err instanceof Error ? err.message : String(err))}`,
    });
  }

  const getTableRowCount = (table: string): number | null => {
    if (!opDb || !allTables.includes(table)) return null;
    try {
      const r = opDb.prepare(`SELECT COUNT(*) AS c FROM "${table.replace(/"/g, '""')}"`).get() as { c: number };
      return r.c;
    } catch {
      return null;
    }
  };

  // Document external systems genuinely inaccessible in read-only local scan
  unaccessibleSystems.push(
    {
      target: 'Render Production Dashboard & Environment Secrets',
      reasonAr: 'لا يملك الفاحص المحلي وصولاً لواجهة Render API لقراءة حالة النشر أو التحقق من وجود المتغيرات السرية على الإنتاج.',
    },
    {
      target: 'Live External API Quotas & Billing Subscriptions',
      reasonAr: 'لا يُجري المركز طلبات خارجية مدفوعة أو فحص استهلاك الحصص الحية حفاظاً على الموارد وقواعد الأمان.',
    },
    {
      target: 'External Python Workers Runtime Memory',
      reasonAr: 'يتم فحص وجود ملفات research-worker محلياً فقط دون استدعاء أو فحص خوادم Python البعيدة.',
    }
  );

  // Deduplicated Env Var Beneficiary Map
  const envBeneficiaries = new Map<string, Set<string>>();
  const registerEnvBeneficiary = (envName: string, unitId: string) => {
    const clean = envName.trim();
    if (!clean || clean === 'NODE_ENV' || clean === 'VITEST') return;
    if (!envBeneficiaries.has(clean)) envBeneficiaries.set(clean, new Set());
    envBeneficiaries.get(clean)!.add(unitId);
  };

  const checkEnvWithAliases = (envName: string) => {
    const primary = checkEnvPresenceOnly(envName);
    if (primary.present) return { ...primary, matchedName: envName };
    const aliases = ENV_VAR_CATALOG[envName]?.aliases || [];
    for (const alias of aliases) {
      const a = checkEnvPresenceOnly(alias);
      if (a.present) return { ...a, matchedName: alias };
    }
    return { ...primary, matchedName: envName };
  };

  const buildEnvEntry = (envName: string, beneficiaries: string[]): EnvVarAuditEntry => {
    const presence = checkEnvWithAliases(envName);
    const meta = ENV_VAR_CATALOG[envName];
    return {
      name: envName,
      present: presence.present,
      purposeAr: meta?.purposeAr || `متغير بيئة مذكور في الكود (${envName}).`,
      beneficiaries,
      officialUrl: meta?.officialUrl ?? null,
      whereToAdd: meta?.whereToAdd || `إعدادات متغيرات البيئة باسم ${envName}`,
      requiredForLive: meta?.requiredForLive ?? false,
      isSecret: meta?.isSecret ?? true,
      validationState: presence.present
        ? meta?.isSecret === false
          ? 'PRESENT_DEFAULT_CONFIG'
          : 'PRESENT_UNVERIFIED_LIVE'
        : 'MISSING',
    };
  };

  const entities: AuditEntityReport[] = [];
  const engineeringReports: EngineeringReport[] = [];
  const rootCauses: RootCauseFinding[] = [];
  const dependencyEdges: DependencyEdge[] = [];
  const requirementsByKey = new Map<string, Omit<RequirementItem, 'taskId'>>();

  const addRequirement = (item: Omit<RequirementItem, 'taskId'>) => {
    const existing = requirementsByKey.get(item.canonicalKey);
    if (existing) {
      const merged = new Set([...existing.beneficiaries, ...item.beneficiaries]);
      existing.beneficiaries = Array.from(merged).sort();
      return;
    }
    requirementsByKey.set(item.canonicalKey, {
      ...item,
      beneficiaries: Array.from(new Set(item.beneficiaries)).sort(),
    });
  };

  // Pre-register env vars from unit catalog & source registries
  for (const spec of UNIT_CATALOG) {
    for (const ev of spec.referencedEnvVars) registerEnvBeneficiary(ev, spec.entityId);
  }
  for (const s of emp009Sources) {
    if (s.env_key_name) registerEnvBeneficiary(String(s.env_key_name), 'EMP-009');
  }
  for (const s of emp004Sources) {
    if (s.required_env_var) registerEnvBeneficiary(String(s.required_env_var), 'EMP-004');
  }

  // Helper to build data source entries for units that maintain source registries
  const buildUnitDataSources = (entityId: string): DataSourceAuditEntry[] => {
    const list: DataSourceAuditEntry[] = [];
    if (entityId === 'EMP-009') {
      for (const s of emp009Sources) {
        const envName = s.env_key_name ? String(s.env_key_name) : null;
        const envPresent = envName ? checkEnvPresenceOnly(envName).present : null;
        const rawStatus = String(s.connection_status || 'UNKNOWN');
        const mapped = mapRawConnectionStatus(rawStatus);
        list.push({
          sourceId: String(s.source_id),
          providerName: String(s.provider_name || s.source_id),
          ownerUnit: 'EMP-009',
          connectionStatus: mapped,
          rawStatus,
          envVarName: envName,
          envVarPresent: envPresent,
          officialUrl: envName ? ENV_VAR_CATALOG[envName]?.officialUrl ?? null : null,
          lastRetrievalAt: s.last_retrieval_at ? String(s.last_retrieval_at) : null,
          lastHttpStatus: typeof s.last_http_status === 'number' ? s.last_http_status : null,
          notes: redactSecrets(s.notes ? String(s.notes) : ''),
          evidence: {
            source: `SQLite emp009_sources (${String(s.source_id)})`,
            checkedAt: startedAt,
            method: 'SQLITE_READONLY',
            actualResult: `connection_status=${rawStatus}${envName ? ` · ${envName}=${envPresent ? 'PRESENT' : 'MISSING'}` : ' · PUBLIC_NO_KEY'}`,
            confidence: 'HIGH',
          },
        });
      }
    } else if (entityId === 'EMP-008') {
      for (const s of emp008Sources) {
        const rawStatus = String(s.connection_status || 'UNKNOWN');
        const mapped = mapRawConnectionStatus(rawStatus);
        const pid = String(s.provider_id);
        const envVar =
          pid === 'BLS'
            ? 'BLS_API_KEY'
            : pid === 'BEA'
              ? 'BEA_API_KEY'
              : pid === 'FINNHUB' || /NEWS/i.test(pid)
                ? 'EMP008_NEWS_API_KEY'
                : null;
        const envPresent = envVar ? checkEnvPresenceOnly(envVar).present : null;
        list.push({
          sourceId: pid,
          providerName: String(s.provider_name || pid),
          ownerUnit: 'EMP-008',
          connectionStatus: mapped,
          rawStatus,
          envVarName: envVar,
          envVarPresent: envPresent,
          officialUrl: s.documentation_url ? String(s.documentation_url) : s.official_url ? String(s.official_url) : null,
          lastRetrievalAt: s.last_successful_retrieval ? String(s.last_successful_retrieval) : null,
          lastHttpStatus: typeof s.last_http_status === 'number' ? s.last_http_status : null,
          notes: redactSecrets(String(s.subscription_requirement || s.evidence_reference || '')),
          evidence: {
            source: `SQLite emp008_news_sources (${pid})`,
            checkedAt: startedAt,
            method: 'SQLITE_READONLY',
            actualResult: `connection_status=${rawStatus}${s.last_http_status ? ` · HTTP ${s.last_http_status}` : ''}`,
            confidence: 'HIGH',
          },
        });
      }
    } else if (entityId === 'EMP-004') {
      for (const s of emp004Sources) {
        const envName = s.required_env_var ? String(s.required_env_var) : null;
        const envPresent = envName ? checkEnvPresenceOnly(envName).present : null;
        const rawStatus = String(s.connection_status || 'UNKNOWN');
        list.push({
          sourceId: String(s.source_id),
          providerName: String(s.provider || s.source_id),
          ownerUnit: 'EMP-004',
          connectionStatus: mapRawConnectionStatus(rawStatus),
          rawStatus,
          envVarName: envName,
          envVarPresent: envPresent,
          officialUrl: envName ? ENV_VAR_CATALOG[envName]?.officialUrl ?? null : null,
          lastRetrievalAt: s.last_successful_retrieval ? String(s.last_successful_retrieval) : null,
          lastHttpStatus: null,
          notes: redactSecrets(String(s.validation_evidence || '')),
          evidence: {
            source: `SQLite emp004_sources (${String(s.source_id)})`,
            checkedAt: startedAt,
            method: 'SQLITE_READONLY',
            actualResult: `connection_status=${rawStatus}${envName ? ` · ${envName}=${envPresent ? 'PRESENT' : 'MISSING'}` : ''}`,
            confidence: 'HIGH',
          },
        });
      }
    }
    return list;
  };

  // Track which files have real engineering findings
  let engCounter = 1;
  const emitEngineeringReport = (params: Omit<EngineeringReport, 'reportId' | 'discoveredAt'>) => {
    engineeringReports.push({
      ...params,
      reportId: `ENG-RPT-${String(engCounter++).padStart(3, '0')}`,
      discoveredAt: startedAt,
    });
  };

  // Scan CEO, Directors, and Employees
  const subordinatesBySupervisor = new Map<string, string[]>();
  for (const spec of UNIT_CATALOG) {
    if (spec.expectedSupervisorId) {
      if (!subordinatesBySupervisor.has(spec.expectedSupervisorId)) {
        subordinatesBySupervisor.set(spec.expectedSupervisorId, []);
      }
      subordinatesBySupervisor.get(spec.expectedSupervisorId)!.push(spec.entityId);
    }
  }

  for (const spec of UNIT_CATALOG) {
    const dbRow = agentsMap.get(spec.entityId);
    const nameAr = String(dbRow?.name_ar || spec.entityId);
    const nameEn = String(dbRow?.name_en || spec.entityId);
    const roleTitle = String(dbRow?.role_title || spec.roleSummaryAr);
    const opStatus = String(dbRow?.status || 'UNKNOWN');
    const implStatus = String(dbRow?.implementation_status || 'UNKNOWN');
    const testStatus = String(dbRow?.test_status || 'UNKNOWN');
    const approvalStatus = String(dbRow?.approval_status || 'UNKNOWN');
    const taskCountLive = Number(dbRow?.task_count || 0);
    const supervisorId = dbRow?.supervisor_id ? String(dbRow.supervisor_id) : spec.expectedSupervisorId;

    let responsibilities: string[] = [spec.roleSummaryAr];
    let permissions: string[] = [];
    try {
      if (typeof dbRow?.responsibilities_json === 'string') {
        responsibilities = JSON.parse(dbRow.responsibilities_json) as string[];
      }
    } catch {
      // keep default
    }
    try {
      if (typeof dbRow?.permissions_json === 'string') {
        permissions = JSON.parse(dbRow.permissions_json) as string[];
      }
    } catch {
      // keep empty
    }

    // Collect & inspect real code & UI files
    const filePaths = new Set<string>();
    for (const p of [...spec.codePaths, ...spec.uiPaths]) {
      for (const resolved of resolveFileList(p, 35)) {
        filePaths.add(resolved);
      }
    }

    const filesInspected: FileInspectionSummary[] = [];
    let totalLines = 0;
    let totalTodos = 0;
    let flaggedStubs: Array<{ file: string; markers: string[]; snippet: string | null }> = [];
    const discoveredEnvVars = new Set<string>(spec.referencedEnvVars);

    for (const fp of Array.from(filePaths).sort()) {
      const { summary, contentPreview } = scanFileTracked(fp);
      filesInspected.push(summary);
      if (summary.exists) {
        totalLines += summary.linesCount;
        totalTodos += summary.todoMarkersCount;
        for (const ev of summary.envVarsReferenced) {
          discoveredEnvVars.add(ev);
          registerEnvBeneficiary(ev, spec.entityId);
        }
        if (summary.stubOrBlockedMarkers.length > 0 || summary.todoMarkersCount >= 3) {
          flaggedStubs.push({
            file: fp,
            markers: summary.stubOrBlockedMarkers.length > 0 ? summary.stubOrBlockedMarkers : [`TODO_COUNT:${summary.todoMarkersCount}`],
            snippet: contentPreview
              ? [
                  ...contentPreview
                    .split(/\r?\n/)
                    .filter((l) => /\b(?:TODO|FIXME|HACK|XXX|NOT_IMPLEMENTED|AWAITING_PEER_BUILD|UNBUILT_PEER|MOCK_ONLY|SYNTHETIC_ONLY)\b/.test(l)),
                  ...detectPlaceholderStubLines(contentPreview),
                ]
                  .slice(0, 4)
                  .join('\n') || null
              : null,
          });
        }
      }
    }

    // Check DB tables for this unit
    const matchingTables = new Set<string>(spec.exactTables);
    for (const t of allTables) {
      if (spec.tablePrefixes.some((pfx) => t.startsWith(pfx))) {
        matchingTables.add(t);
      }
    }
    const databaseTables = Array.from(matchingTables)
      .sort()
      .map((table) => ({
        table,
        exists: allTables.includes(table),
        rowCount: getTableRowCount(table),
      }));

    // Build env var entries for this unit
    const envVars: EnvVarAuditEntry[] = Array.from(discoveredEnvVars)
      .filter((n) => n !== 'NODE_ENV' && n !== 'VITEST')
      .sort()
      .map((ev) => buildEnvEntry(ev, Array.from(envBeneficiaries.get(ev) || [spec.entityId]).sort()));

    // Check unit data sources
    const dataSources = buildUnitDataSources(spec.entityId);

    // Check peer/supervisor connections (real DB counts from agent_messages)
    const peerConnections: AuditEntityReport['peerConnections'] = [];
    if (supervisorId) {
      const outbound = messagesByPair.get(`${spec.entityId}->${supervisorId}`) || 0;
      const inbound = messagesByPair.get(`${supervisorId}->${spec.entityId}`) || 0;
      peerConnections.push({
        peerId: supervisorId,
        direction: 'SUPERVISOR_CHANNEL',
        messageCount: outbound + inbound,
        status: outbound + inbound > 0 ? 'VERIFIED' : 'PRESENT',
        note:
          outbound + inbound > 0
            ? `تم رصد ${outbound + inbound} رسالة فعلية بين ${spec.entityId} و${supervisorId}.`
            : 'القناة متاحة عبر الناقل الموحد لكن لم يُسجل تبادل رسائل بعد في قاعدة البيانات التشغيلية الحالية.',
      });
      dependencyEdges.push({
        id: `EDGE-SUP-${supervisorId}-${spec.entityId}`,
        fromId: supervisorId,
        fromType: 'ENTITY',
        toId: spec.entityId,
        toType: 'ENTITY',
        relation: 'SUPERVISES',
        status: 'PRESENT',
        label: `يشرف على`,
      });
    }

    // Check test files presence
    const existingTests = spec.testFiles.filter((tf) => fs.existsSync(path.resolve(process.cwd(), tf)));

    // Build evidence-backed Capability Checks
    const checks: CapabilityCheck[] = [];
    const gapsSummaryAr: string[] = [];
    const unverifiedItemsAr: string[] = [];

    // 1. Registry presence
    checks.push({
      checkId: `${spec.entityId}-REGISTRY`,
      labelAr: 'التسجيل في قاعدة البيانات المؤسسية',
      labelEn: 'Agent Registry Presence',
      status: dbRow ? 'PRESENT' : 'MISSING',
      weight: 0.5,
      category: dbRow ? 'E_COMPLETED_VERIFIED' : 'B_PROGRAMMING_REQUIRED',
      detail: dbRow
        ? `مسجل بحالة تشغيل ${opStatus} وتنفيذ ${implStatus} (ملاحظة: التسجيل وحده لا يثبت أداء المهام).`
        : 'غير مسجل في جدول agents.',
      evidence: {
        source: 'SQLite agents',
        checkedAt: startedAt,
        method: 'SQLITE_READONLY',
        actualResult: dbRow ? `id=${spec.entityId} · status=${opStatus} · implementation=${implStatus}` : 'MISSING_ROW',
        confidence: 'HIGH',
      },
    });

    // 2. Code & UI presence
    const codeExists = filesInspected.some((f) => f.exists);
    const uiExists = spec.uiPaths.every((p) => fs.existsSync(path.resolve(process.cwd(), p)));
    checks.push({
      checkId: `${spec.entityId}-CODE`,
      labelAr: 'اكتمال ملفات الكود والواجهة',
      labelEn: 'Code & UI Modules',
      status: codeExists && uiExists ? (flaggedStubs.length > 0 ? 'PARTIAL' : 'FUNCTIONAL') : codeExists ? 'PARTIAL' : 'MISSING',
      weight: 1.5,
      category: codeExists && uiExists && flaggedStubs.length === 0 ? 'E_COMPLETED_VERIFIED' : 'B_PROGRAMMING_REQUIRED',
      detail: `${filesInspected.filter((f) => f.exists).length} ملف موجود (${totalLines} سطر برمجي)${flaggedStubs.length > 0 ? ` · رُصدت علامات غير مكتملة في ${flaggedStubs.length} ملف` : ''}.`,
      evidence: {
        source: spec.codePaths.join(', '),
        checkedAt: startedAt,
        method: 'FILE_INSPECTION',
        actualResult: `files=${filesInspected.filter((f) => f.exists).length}, lines=${totalLines}, stubs=${flaggedStubs.length}`,
        confidence: 'HIGH',
      },
    });

    // 3. Dedicated Database tables
    const missingTables = databaseTables.filter((t) => !t.exists);
    if (databaseTables.length > 0) {
      checks.push({
        checkId: `${spec.entityId}-DB`,
        labelAr: 'جاهزية جداول قاعدة البيانات الخاصة بالوحدة',
        labelEn: 'Database Tables Readiness',
        status: missingTables.length === 0 ? 'VERIFIED' : missingTables.length < databaseTables.length ? 'PARTIAL' : 'MISSING',
        weight: 1.0,
        category: missingTables.length === 0 ? 'E_COMPLETED_VERIFIED' : 'B_PROGRAMMING_REQUIRED',
        detail: `${databaseTables.length - missingTables.length}/${databaseTables.length} جدول موجود في SQLite.`,
        evidence: {
          source: 'SQLite sqlite_master',
          checkedAt: startedAt,
          method: 'SQLITE_READONLY',
          actualResult: missingTables.length === 0 ? `ALL_${databaseTables.length}_TABLES_PRESENT` : `MISSING: ${missingTables.map((t) => t.table).join(', ')}`,
          confidence: 'HIGH',
        },
      });
      if (missingTables.length > 0) {
        gapsSummaryAr.push(`جداول ناقصة: ${missingTables.map((t) => t.table).join('، ')}`);
      }
    }

    // 4. Environment / API Keys check
    const requiredMissingEnv = envVars.filter((e) => e.requiredForLive && !e.present);
    const presentUnverifiedEnv = envVars.filter((e) => e.present && e.isSecret);
    if (envVars.length > 0) {
      checks.push({
        checkId: `${spec.entityId}-ENV`,
        labelAr: 'توفر مفاتيح API ومتغيرات البيئة المطلوبة',
        labelEn: 'Required Env Vars & Keys',
        status: requiredMissingEnv.length === 0 ? (presentUnverifiedEnv.length > 0 ? 'PARTIAL' : 'PRESENT') : 'MISSING',
        weight: 1.2,
        category: requiredMissingEnv.length === 0 ? 'D_CONFIGURATION_REQUIRED' : 'A_USER_ACTION_REQUIRED',
        detail:
          requiredMissingEnv.length === 0
            ? `كل المتغيرات الإلزامية موجودة محلياً (${presentUnverifiedEnv.length} سر لم يُتحقق من صلاحيته الحية عبر الإنترنت).`
            : `متغيرات إلزامية مفقودة في البيئة الحالية: ${requiredMissingEnv.map((e) => e.name).join('، ')}.`,
        evidence: {
          source: 'process.env (boolean presence only)',
          checkedAt: startedAt,
          method: 'ENV_PRESENCE_CHECK',
          actualResult: `present=${envVars.filter((e) => e.present).length}/${envVars.length}, missing_required=${requiredMissingEnv.length}`,
          confidence: 'HIGH',
          unableToVerifyReason: presentUnverifiedEnv.length > 0 ? 'لا يتم فحص صلاحية المفاتيح الحية عبر الشبكة في الوضع القرائي.' : null,
        },
      });
      if (requiredMissingEnv.length > 0) {
        gapsSummaryAr.push(`مفاتيح/متغيرات مطلوبة غير موجودة: ${requiredMissingEnv.map((e) => e.name).join('، ')}`);
      }
      if (presentUnverifiedEnv.length > 0) {
        unverifiedItemsAr.push(`صلاحية المفاتيح الموجودة محلياً لم تُختبر حياً: ${presentUnverifiedEnv.map((e) => e.name).join('، ')}`);
      }
    }

    // 5. External Data Sources (EMP-004, EMP-008, EMP-009)
    if (dataSources.length > 0) {
      const connectedSrcs = dataSources.filter((s) => s.connectionStatus === 'CONNECTED' || s.connectionStatus === 'VERIFIED').length;
      const missingSrcs = dataSources.filter((s) => s.connectionStatus === 'MISSING' || s.connectionStatus === 'FAILED').length;
      checks.push({
        checkId: `${spec.entityId}-SOURCES`,
        labelAr: 'اتصال مصادر البيانات الخارجية المسجلة',
        labelEn: 'External Data Sources',
        status: connectedSrcs === dataSources.length ? 'CONNECTED' : connectedSrcs > 0 ? 'PARTIAL' : 'MISSING',
        weight: 1.5,
        category: connectedSrcs === dataSources.length ? 'E_COMPLETED_VERIFIED' : 'C_EXTERNAL_SERVICE_REQUIRED',
        detail: `${connectedSrcs}/${dataSources.length} مصدر متصل فعلياً (${missingSrcs} غير متصل/مفقود).`,
        evidence: {
          source: `SQLite ${spec.entityId.toLowerCase().replace('-', '')} source registry`,
          checkedAt: startedAt,
          method: 'SQLITE_READONLY',
          actualResult: `connected=${connectedSrcs}/${dataSources.length}, missing_or_failed=${missingSrcs}`,
          confidence: 'HIGH',
        },
      });
      if (connectedSrcs < dataSources.length) {
        gapsSummaryAr.push(`${dataSources.length - connectedSrcs} مصدر بيانات خارجي غير متصل فعلياً.`);
      }
    }

    // 6. Automated test & governance approval check (honest!)
    const isUnconditionallyApproved = approvalStatus === 'APPROVED';
    const isApprovedWithLimitations = approvalStatus === 'APPROVED_WITH_LIMITATIONS';
    const emp1SummarySuffix =
      spec.entityId === 'EMP-001' && emp001TestsSummary && emp001GatesSummary
        ? ` · اختبارات الوحدة: ${emp001TestsSummary.passed}/${emp001TestsSummary.total} PASSED · البوابات: ${emp001GatesSummary.passed} PASSED / ${emp001GatesSummary.limited} LIMITED / ${emp001GatesSummary.blocked} BLOCKED`
        : '';

    checks.push({
      checkId: `${spec.entityId}-TESTS`,
      labelAr: 'ملفات الاختبار وحالة الاعتماد في السجل',
      labelEn: 'Tests & Approval State',
      status:
        testStatus === 'TESTED' && isUnconditionallyApproved
          ? 'VERIFIED'
          : testStatus === 'TESTED' && isApprovedWithLimitations
            ? 'FUNCTIONAL'
            : existingTests.length > 0
              ? 'PARTIAL'
              : 'MISSING',
      weight: 0.8,
      category:
        testStatus === 'TESTED' && (isUnconditionallyApproved || isApprovedWithLimitations)
          ? 'E_COMPLETED_VERIFIED'
          : 'B_PROGRAMMING_REQUIRED',
      detail: `ملفات اختبار موجودة: ${existingTests.length} · حالة test_status=${testStatus} · approval_status=${approvalStatus}${emp1SummarySuffix}.`,
      evidence: {
        source: 'agents + test file existence',
        checkedAt: startedAt,
        method: 'FILE_INSPECTION',
        actualResult: `testFiles=${existingTests.length}, test_status=${testStatus}, approval_status=${approvalStatus}${emp1SummarySuffix}`,
        confidence: 'HIGH',
        unableToVerifyReason:
          existingTests.length > 0 && !isUnconditionallyApproved
            ? 'يوجد اعتماد مشروط بقيود مسجلة أو لم يُعد تشغيل جميع اختبارات Vitest أثناء الفحص القرائي.'
            : null,
      },
    });
    if (existingTests.length === 0) {
      gapsSummaryAr.push('لا توجد ملفات اختبار آلي مخصصة ومسجلة لهذه الوحدة.');
    }
    if (testStatus !== 'TESTED' || !isUnconditionallyApproved) {
      if (isApprovedWithLimitations) {
        unverifiedItemsAr.push(
          `حالة السجل: test_status=${testStatus} و approval_status=APPROVED_WITH_LIMITATIONS (جاهزية مشروطة بوجود قيود معايرة أو مزود خارجي).`
        );
      } else {
        unverifiedItemsAr.push(`حالة السجل ما زالت test_status=${testStatus} و approval_status=${approvalStatus}.`);
      }
    }

    // 7. Special honesty note for IDLE units
    if (opStatus === 'IDLE') {
      unverifiedItemsAr.push('الحالة التشغيلية IDLE لا تعني أن الوحدة معطلة؛ لم تُنفّذ لها مهمة تشغيلية حديثة وقت الفحص.');
    }

    // 8. Check EMP-009 BLOCKED peer contracts specifically
    if (spec.entityId === 'EMP-009' && emp009BlockedPeers.length > 0) {
      const blockedIds = Array.from(new Set(emp009BlockedPeers.map((b) => b.peer_id)));
      checks.push({
        checkId: 'EMP-009-BLOCKED-CONTRACTS',
        labelAr: 'عقود التكامل مع EMP-014 وEMP-015',
        labelEn: 'Peer Contracts (EMP-014/015)',
        status: 'BLOCKED',
        weight: 0.7,
        category: 'F_BLOCKED_UNKNOWN',
        detail: `رُصدت عقود بحالة BLOCKED للوحدات: ${blockedIds.join('، ')} — السبب المسجل: بانتظار نقاط تكامل مخصصة.`,
        evidence: {
          source: 'SQLite emp009_integration_messages',
          checkedAt: startedAt,
          method: 'SQLITE_READONLY',
          actualResult: `blocked_peers=${blockedIds.join(',')}`,
          confidence: 'HIGH',
          unableToVerifyReason: 'عقود مخصصة بين EMP-009 وهاتين الوحدتين غير موثقة كنقاط تنفيذ نشطة.',
        },
      });
      gapsSummaryAr.push(`عقود EMP-009 مع (${blockedIds.join('، ')}) ما زالت بحالة BLOCKED بانتظار قرار وتطوير تكامل مخصص.`);
    }

    // Emit Engineering Reports for genuinely detected stubs/blocked markers or missing test suites
    if (flaggedStubs.length > 0) {
      const first = flaggedStubs[0];
      emitEngineeringReport({
        entityId: spec.entityId,
        affectedFunction: first.file.split('/').pop() || first.file,
        fileName: path.basename(first.file),
        fullPath: first.file,
        symbolOrEngine: spec.entityId,
        problemAr: `رُصدت علامات عمل غير مكتمل أو معلق (${first.markers.join(', ')}) داخل ${first.file}.`,
        technicalCauseAr: 'وجود علامات برمجية تشير إلى منطق معلق، أو تكامل ينتظر بناء/اعتماد، أو مهام TODO مفتوحة.',
        currentBehaviorAr: `الوحدة تعمل جزئياً لكن المسار المشار إليه في ${first.file} يحتوي على: ${first.markers.join(', ')}.`,
        desiredBehaviorAr: 'مراجعة الكود المرتبط وإكمال المسارات المعلقة أو توثيق حدود النطاق رسمياً بعد موافقة الإدارة.',
        requiredModificationAr: 'مراجعة الأسطر الموضحة أدناه وتنفيذ المعالجة المطلوبة يدوياً ثم إضافة اختبار تحقق.',
        relevantCurrentCode: first.snippet,
        proposedCode: null,
        proposedCodeConfidence: 'REQUIRES_DEEPER_INSPECTION',
        dependencies: envVars.map((e) => e.name),
        affectedFiles: flaggedStubs.map((s) => s.file),
        manualStepsAr: [
          `افتح الملف ${first.file} وراجع جميع مواضع (${first.markers.join(', ')}).`,
          'حدد إن كان السلوك المعلق مقصوداً لحوكمة الصلاحيات أم يحتاج إكمالاً برمجياً.',
          'طبّق التعديل يدوياً بعد أخذ نسخة احتياطية واختبره في بيئة معزولة.',
        ],
        requiredTestsAr: ['تشغيل اختبار الوحدة الخاص بالملف', 'التحقق من عدم كسر العقود المرتبطة', 'إعادة الفحص عبر هذا المركز'],
        expectedResultAr: 'زوال العائق أو توثيقه بوضوح وتحديث حالة الفحص إلى VERIFIED/FUNCTIONAL.',
        priority: first.markers.includes('NOT_IMPLEMENTED') ? 'HIGH' : 'MEDIUM',
        evidence: {
          source: first.file,
          checkedAt: startedAt,
          method: 'STATIC_CODE_ANALYSIS',
          actualResult: `markers=${first.markers.join(',')}`,
          confidence: 'MEDIUM',
        },
      });
    }

    if (existingTests.length === 0) {
      addRequirement({
        canonicalKey: `CODE_TEST_${spec.entityId}`,
        titleAr: `إضافة اختبارات آلية مخصصة لوحدة ${spec.entityId}`,
        requirementName: `Automated test suite for ${spec.entityId}`,
        category: 'B_PROGRAMMING_REQUIRED',
        requirementType: 'TESTING',
        beneficiaries: [spec.entityId],
        primaryEntityId: spec.entityId,
        envVarName: null,
        nonSecretSuggestedValue: null,
        officialUrl: null,
        acquisitionStepsAr: ['تحديد حالات الاختبار الأساسية لوحدة ' + spec.entityId, 'كتابة ملف اختبار Vitest معزول'],
        whereToAddAr: `مجلد الاختبارات الخاص بـ ${spec.entityId}`,
        reasonAr: 'لا يوجد ملف اختبار آلي مسجل للوحدة لإثبات صحة وظائفها بشكل مستقل.',
        unlockedCapabilityAr: 'التحقق المستمر من جاهزية الوحدة قبل أي ترقية أو اعتماد.',
        priority: 'MEDIUM',
        owner: 'ENGINEERING',
        status: 'MISSING',
        registryState: 'OPEN',
        firstDiscoveredAt: startedAt,
        lastVerifiedAt: startedAt,
        lastVerificationResult: 'لم يُرصد ملف اختبار مخصص في الفهرس المعتمد.',
        evidence: {
          source: 'Unit test path check',
          checkedAt: startedAt,
          method: 'FILE_INSPECTION',
          actualResult: 'MISSING_DEDICATED_TEST_FILE',
          confidence: 'HIGH',
        },
      });
    } else {
      const verifiedExec = getVerifiedTestEvidence(spec.entityId, existingTests);
      if (verifiedExec.verified) {
        const rec = verifiedExec.record;
        addRequirement({
          canonicalKey: `CODE_TEST_${spec.entityId}`,
          titleAr: `اختبارات وحدة ${spec.entityId} مُشغّلة وناجحة (${rec.passed}/${rec.total})`,
          requirementName: `Automated test suite for ${spec.entityId}`,
          category: 'E_COMPLETED_VERIFIED',
          requirementType: 'VERIFIED_CAPABILITY',
          beneficiaries: [spec.entityId],
          primaryEntityId: spec.entityId,
          envVarName: null,
          nonSecretSuggestedValue: null,
          officialUrl: null,
          acquisitionStepsAr: ['لا يتطلب إجراءً إضافياً؛ تم تشغيل الاختبارات فعلياً ومطابقة بصمة الملفات.'],
          whereToAddAr: existingTests.join(', '),
          reasonAr: `تم التحقق الفعلي عبر ${rec.runner}: نجاح ${rec.passed} من ${rec.total} (فشل ${rec.failed}) بتاريخ ${rec.executedAt}.`,
          unlockedCapabilityAr: 'تحقق آلي موثق لوحدة ' + spec.entityId,
          priority: 'LOW',
          owner: 'NONE',
          status: 'VERIFIED',
          registryState: 'RESOLVED_VERIFIED',
          firstDiscoveredAt: startedAt,
          lastVerifiedAt: rec.executedAt,
          lastVerificationResult: `تشغيل فعلي ناجح (${rec.passed}/${rec.total}) عبر ${rec.runner} مع تطابق بصمات SHA-256 لملفات: ${existingTests.join('، ')}.`,
          evidence: {
            source: existingTests.join(', '),
            checkedAt: rec.executedAt,
            method: 'HASH_INTEGRITY',
            actualResult: `EXECUTED_PASS_${rec.passed}_OF_${rec.total}`,
            confidence: 'HIGH',
          },
        });
      } else {
        addRequirement({
          canonicalKey: `CODE_TEST_${spec.entityId}`,
          titleAr: `ملفات اختبار ${spec.entityId} موجودة — يلزم تشغيل موثق`,
          requirementName: `Automated test suite for ${spec.entityId}`,
          category: 'D_CONFIGURATION_REQUIRED',
          requirementType: 'VERIFICATION_GAP',
          beneficiaries: [spec.entityId],
          primaryEntityId: spec.entityId,
          envVarName: null,
          nonSecretSuggestedValue: null,
          officialUrl: null,
          acquisitionStepsAr: ['شغّل حزمة الاختبار الفعلية وحدّث سجل النتائج الموثق بالبصمات.'],
          whereToAddAr: existingTests.join(', '),
          reasonAr: `وجود الملف لا يكفي لإثبات النجاح. ${verifiedExec.reason}`,
          unlockedCapabilityAr: 'تحقق آلي فعلي وموثق لوحدة ' + spec.entityId,
          priority: 'MEDIUM',
          owner: 'ENGINEERING',
          status: 'PRESENT',
          registryState: 'OPEN',
          firstDiscoveredAt: startedAt,
          lastVerifiedAt: startedAt,
          lastVerificationResult: `ملفات الاختبار موجودة (${existingTests.length}) لكن بدون نتيجة تشغيل مطابقة للبصمة الحالية.`,
          evidence: {
            source: existingTests.join(', '),
            checkedAt: startedAt,
            method: 'FILE_INSPECTION',
            actualResult: 'FILE_EXISTS_EXECUTION_REQUIRED',
            confidence: 'MEDIUM',
            unableToVerifyReason: verifiedExec.reason,
          },
        });
      }
    }

    // Add Data Source dependency edges
    for (const ds of dataSources) {
      dependencyEdges.push({
        id: `EDGE-DS-${spec.entityId}-${ds.sourceId}`,
        fromId: spec.entityId,
        fromType: 'ENTITY',
        toId: ds.sourceId,
        toType: 'DATA_SOURCE',
        relation: 'DEPENDS_ON_SOURCE',
        status: ds.connectionStatus,
        label: ds.rawStatus,
      });
    }
    for (const ev of envVars) {
      dependencyEdges.push({
        id: `EDGE-EV-${spec.entityId}-${ev.name}`,
        fromId: spec.entityId,
        fromType: 'ENTITY',
        toId: ev.name,
        toType: 'ENV_VAR',
        relation: 'DEPENDS_ON_KEY',
        status: ev.present ? 'PRESENT' : 'MISSING',
        label: ev.present ? 'موجود' : 'مفقود',
      });
    }

    const readiness = computeReadinessFromChecks(checks);
    const overallStatus = summarizeOverallStatus(checks);

    entities.push({
      entityId: spec.entityId,
      tier: spec.tier,
      nameAr,
      nameEn,
      roleTitle,
      supervisorId,
      subordinates: subordinatesBySupervisor.get(spec.entityId) || [],
      operationalStatusRaw: opStatus,
      implementationStatusRaw: implStatus,
      testStatusRaw: testStatus,
      approvalStatusRaw: approvalStatus,
      overallStatus,
      readOnlyBoundary: spec.entityId.startsWith('EMP-001') || spec.entityId.startsWith('EMP-002') || spec.entityId === 'EMP-009' || spec.entityId === 'EMP-014',
      readiness,
      responsibilities,
      permissions,
      enginesCount: filesInspected.filter((f) => f.exists).length,
      filesInspected,
      databaseTables,
      envVars,
      dataSources,
      peerConnections,
      checks,
      gapsSummaryAr,
      unverifiedItemsAr,
      lastScannedAt: startedAt,
      taskCountLive,
    });
  }

  // Inspect the 3 PROTECTED SYSTEMS (100% READ-ONLY + SHA-256 protection baseline)
  const protectedFileHashes: Array<{ path: string; sha256: string }> = [];
  for (const sys of PROTECTED_SYSTEMS_CATALOG) {
    const filesInspected: FileInspectionSummary[] = [];
    const checks: CapabilityCheck[] = [];
    const gapsSummaryAr: string[] = [];
    const unverifiedItemsAr: string[] = [];

    for (const fp of sys.files) {
      const { summary } = scanFileTracked(fp);
      filesInspected.push(summary);
      if (summary.exists && summary.sha256) {
        protectedFileHashes.push({ path: fp, sha256: summary.sha256 });
      }
      checks.push({
        checkId: `${sys.entityId}-FILE-${path.basename(fp)}`,
        labelAr: `سلامة وجود الملف ${path.basename(fp)}`,
        labelEn: fp,
        status: summary.exists ? 'VERIFIED' : 'MISSING',
        weight: 1.0,
        category: summary.exists ? 'E_COMPLETED_VERIFIED' : 'B_PROGRAMMING_REQUIRED',
        detail: summary.exists
          ? `${summary.linesCount} سطر · ${summary.exportedSymbols.length} تصدير · تم فحصه بوضع القراءة فقط دون تعديل.`
          : `الملف غير موجود في ${fp}.`,
        evidence: {
          source: fp,
          checkedAt: startedAt,
          method: 'HASH_INTEGRITY',
          actualResult: summary.exists ? `sha256=${summary.sha256?.slice(0, 12)}...` : 'MISSING',
          confidence: 'HIGH',
        },
      });
    }

    // Check matching tables read-only
    const matchedTables = allTables
      .filter((t) => sys.tableHints.some((h) => t.startsWith(h) || t === h))
      .slice(0, 20)
      .map((table) => ({ table, exists: true, rowCount: getTableRowCount(table) }));

    if (matchedTables.length > 0) {
      checks.push({
        checkId: `${sys.entityId}-DB`,
        labelAr: 'توفر الجداول المرتبطة بالنظام (قراءة فقط)',
        labelEn: 'System Tables',
        status: 'VERIFIED',
        weight: 1.0,
        category: 'E_COMPLETED_VERIFIED',
        detail: `${matchedTables.length} جدول متاح للقراءة.`,
        evidence: {
          source: 'SQLite sqlite_master',
          checkedAt: startedAt,
          method: 'SQLITE_READONLY',
          actualResult: `tables=${matchedTables.length}`,
          confidence: 'HIGH',
        },
      });
    }

    if (sys.entityId === 'SYS-INTERMIND') {
      checks.push({
        checkId: 'SYS-INTERMIND-DLQ',
        labelAr: 'حالة صف الرسائل المتعثرة (DLQ) والرسائل',
        labelEn: 'Message Bus & DLQ State',
        status: totalDlq === 0 ? 'VERIFIED' : 'DEGRADED',
        weight: 0.8,
        category: totalDlq === 0 ? 'E_COMPLETED_VERIFIED' : 'B_PROGRAMMING_REQUIRED',
        detail: `إجمالي الرسائل=${totalAgentMessages} · رسائل DLQ=${totalDlq}.`,
        evidence: {
          source: 'SQLite agent_messages & dead_letter_queue',
          checkedAt: startedAt,
          method: 'SQLITE_READONLY',
          actualResult: `messages=${totalAgentMessages}, dlq=${totalDlq}`,
          confidence: 'HIGH',
        },
      });
      if (totalDlq > 0) {
        gapsSummaryAr.push(`توجد ${totalDlq} رسالة في طابور DLQ تحتاج مراجعة يدوية.`);
      }
    }

    if (sys.entityId === 'SYS-LEARNING') {
      const hasPg = checkEnvPresenceOnly('DATABASE_URL').present;
      checks.push({
        checkId: 'SYS-LEARNING-PG',
        labelAr: 'توفر اتصال PostgreSQL للمزامنة المؤسسية',
        labelEn: 'PostgreSQL Env Readiness',
        status: hasPg ? 'PARTIAL' : 'MISSING',
        weight: 1.0,
        category: hasPg ? 'D_CONFIGURATION_REQUIRED' : 'A_USER_ACTION_REQUIRED',
        detail: hasPg
          ? 'DATABASE_URL موجود (NOT_VERIFIED: لم يُختبر الاتصال الحي من الفاحص القرائي — استخدم /api/persistence/postgres-selftest على Render).'
          : 'NOT_CONFIGURED: DATABASE_URL غير موجود في البيئة المحلية (لا يعكس حالة Render الإنتاجية).',
        evidence: {
          source: 'process.env (DATABASE_URL boolean)',
          checkedAt: startedAt,
          method: 'ENV_PRESENCE_CHECK',
          actualResult: hasPg ? 'NOT_VERIFIED_LIVE' : 'NOT_CONFIGURED',
          confidence: 'HIGH',
        },
      });
      if (!hasPg) gapsSummaryAr.push('DATABASE_URL غير مضبوط محلياً لمزامنة PostgreSQL.');
    }

    unverifiedItemsAr.push('هذا النظام محمي ومستقل: يتم فحصه قرائياً فقط دون تشغيل إجراءات تعديل أو اختبارات طفرة.');

    dependencyEdges.push({
      id: `EDGE-PROT-${sys.entityId}`,
      fromId: 'AUDIT-SELF',
      fromType: 'ENTITY',
      toId: sys.entityId,
      toType: 'PROTECTED_SYSTEM',
      relation: 'MONITORS_READONLY',
      status: 'VERIFIED',
      label: 'فحص قرائي فقط',
    });

    entities.push({
      entityId: sys.entityId,
      tier: 'PROTECTED_SYSTEM',
      nameAr: sys.nameAr,
      nameEn: sys.nameEn,
      roleTitle: 'Protected Independent System (Read-Only Audit)',
      supervisorId: 'CEO-001',
      subordinates: [],
      operationalStatusRaw: 'PROTECTED_READONLY',
      implementationStatusRaw: filesInspected.every((f) => f.exists) ? 'IMPLEMENTED' : 'PARTIAL',
      testStatusRaw: 'NOT_EXECUTED_BY_AUDIT',
      approvalStatusRaw: 'INDEPENDENT',
      overallStatus: summarizeOverallStatus(checks),
      readOnlyBoundary: true,
      readiness: computeReadinessFromChecks(checks),
      responsibilities: [sys.roleSummaryAr],
      permissions: ['READ_ONLY_AUDIT_TARGET'],
      enginesCount: filesInspected.filter((f) => f.exists).length,
      filesInspected,
      databaseTables: matchedTables,
      envVars: sys.envHints.map((ev) => buildEnvEntry(ev, [sys.entityId])),
      dataSources: [],
      peerConnections: [],
      checks,
      gapsSummaryAr,
      unverifiedItemsAr,
      lastScannedAt: startedAt,
      taskCountLive: 0,
    });
  }

  // Protection baseline check
  const protectionIntegrity = verifyOrInitializeProtectionBaseline(protectedFileHashes, startedAt);

  // Build deduplicated MY REQUIRED ACTIONS from all env vars across the institution
  // Skip raw alias env vars when their canonical primary key already tracks them
  const aliasToPrimary = new Map<string, string>();
  for (const [primary, meta] of Object.entries(ENV_VAR_CATALOG)) {
    for (const a of meta.aliases || []) aliasToPrimary.set(a, primary);
  }
  const hasDatabaseUrl = checkEnvPresenceOnly('DATABASE_URL').present;

  for (const [envName, benSet] of Array.from(envBeneficiaries.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    if (aliasToPrimary.has(envName)) continue;
    const beneficiaries = Array.from(benSet).sort();
    const meta = ENV_VAR_CATALOG[envName];
    const presence = checkEnvWithAliases(envName);

    const isDiscreteSqlSuperseded =
      hasDatabaseUrl && ['SQL_HOST', 'SQL_USER', 'SQL_PASSWORD', 'SQL_DB_NAME', 'SQL_PORT'].includes(envName);
    const isExcludedOrRetired = Boolean(meta?.retired || meta?.excludedFromActions || isDiscreteSqlSuperseded);

    if (isExcludedOrRetired && !presence.present) {
      addRequirement({
        canonicalKey: `ENV_NOT_REQUIRED_${envName}`,
        titleAr: `${envName} (غير مطلوب / مستبعد من قائمة النواقص)`,
        requirementName: envName,
        category: 'E_COMPLETED_VERIFIED',
        requirementType: 'ENV_VAR',
        beneficiaries,
        primaryEntityId: beneficiaries[0] || 'INFRA-CORE',
        envVarName: envName,
        nonSecretSuggestedValue: null,
        officialUrl: meta?.officialUrl ?? null,
        acquisitionStepsAr: meta?.acquisitionStepsAr || ['غير مطلوب للتشغيل الحالي.'],
        whereToAddAr: meta?.whereToAdd || 'مستبعد من المطلوب',
        reasonAr: meta?.purposeAr || 'متغير اختياري أو مستبدل أو مستبعد بقرار تشغيلي.',
        unlockedCapabilityAr: meta?.unlockedCapabilityAr || 'غير مطلوب حالياً.',
        priority: 'LOW',
        owner: 'NONE',
        status: 'PRESENT',
        registryState: 'NOT_REQUIRED',
        firstDiscoveredAt: startedAt,
        lastVerifiedAt: startedAt,
        lastVerificationResult: isDiscreteSqlSuperseded
          ? 'غير مطلوب لأن DATABASE_URL مضبوط ويغني عن حقول SQL_* المنفصلة.'
          : meta?.retired
            ? 'متقاعد وتم استبداله برمجياً.'
            : 'مستبعد/اختياري ولا يوقف التشغيل.',
        evidence: {
          source: 'institutionCatalog policy',
          checkedAt: startedAt,
          method: 'CONFIG_PARSE',
          actualResult: 'NOT_REQUIRED',
          confidence: 'HIGH',
        },
      });
      continue;
    }

    if (!presence.present) {
      const isOptional = meta?.requiredForLive === false;
      const isExternalOnly = envName === 'WGC_DATA_TOKEN' || envName === 'INSTITUTIONAL_FEED_URL';
      addRequirement({
        canonicalKey: `ENV_MISSING_${envName}`,
        titleAr: isOptional ? `إضافة متغير اختياري ${envName}` : `إضافة متغير البيئة ${envName}`,
        requirementName: envName,
        category: isExternalOnly ? 'C_EXTERNAL_SERVICE_REQUIRED' : isOptional ? 'D_CONFIGURATION_REQUIRED' : 'A_USER_ACTION_REQUIRED',
        requirementType: envName.includes('URL') ? 'API_URL' : envName.includes('KEY') || envName.includes('TOKEN') || envName.includes('SECRET') ? 'API_KEY' : 'ENV_VAR',
        beneficiaries,
        primaryEntityId: beneficiaries[0] || 'INFRA-CORE',
        envVarName: envName,
        nonSecretSuggestedValue: meta?.nonSecretSuggestedValue ?? null,
        officialUrl: meta?.officialUrl ?? null,
        acquisitionStepsAr: meta?.acquisitionStepsAr || [`احصل على قيمة ${envName} من المزود الرسمي ثم أضفها في بيئة التشغيل.`],
        whereToAddAr: meta?.whereToAdd || `متغيرات البيئة (${envName})`,
        reasonAr: meta?.purposeAr || `مطلوب بواسطة: ${beneficiaries.join('، ')}.`,
        unlockedCapabilityAr: meta?.unlockedCapabilityAr || `تفعيل الوظائف المعتمدة على ${envName}.`,
        priority: meta?.priority || (isOptional ? 'LOW' : 'HIGH'),
        owner: isExternalOnly ? 'EXTERNAL_PROVIDER' : 'USER',
        status: 'MISSING',
        registryState: 'OPEN',
        firstDiscoveredAt: startedAt,
        lastVerifiedAt: startedAt,
        lastVerificationResult: presence.isDefaultPlaceholder
          ? 'المتغير يحتوي قيمة افتراضية مؤقتة (Placeholder) وليس مفتاحاً حقيقياً.'
          : 'المتغير غير موجود في بيئة التشغيل الحالية (تم فحص الوجود فقط دون كشف أي قيم).',
        evidence: {
          source: 'process.env (boolean check)',
          checkedAt: startedAt,
          method: 'ENV_PRESENCE_CHECK',
          actualResult: presence.isDefaultPlaceholder ? 'PLACEHOLDER_VALUE' : 'MISSING',
          confidence: 'HIGH',
        },
      });
    } else {
      // Present — distinguish clearly between existence and live verification!
      const viaAliasNote = presence.matchedName !== envName ? ` عبر الاسم البديل ${presence.matchedName}` : '';
      addRequirement({
        canonicalKey: `ENV_PRESENT_${envName}`,
        titleAr: `تم التحقق من وجود ${envName}${viaAliasNote}`,
        requirementName: envName,
        category: meta?.isSecret === false ? 'E_COMPLETED_VERIFIED' : 'D_CONFIGURATION_REQUIRED',
        requirementType: 'VERIFICATION_GAP',
        beneficiaries,
        primaryEntityId: beneficiaries[0] || 'INFRA-CORE',
        envVarName: envName,
        nonSecretSuggestedValue: null,
        officialUrl: meta?.officialUrl ?? null,
        acquisitionStepsAr: ['لا يلزم إعادة إرسال المفتاح؛ يُوصى بالتحقق من صلاحيته الحية فقط إذا ظهر خطأ اتصال.'],
        whereToAddAr: meta?.whereToAdd || `متغيرات البيئة (${envName})`,
        reasonAr: meta?.purposeAr || `مستخدم بواسطة: ${beneficiaries.join('، ')}.`,
        unlockedCapabilityAr: meta?.unlockedCapabilityAr || `جاهز للاستخدام.`,
        priority: 'LOW',
        owner: 'OPS_CONFIG',
        status: meta?.isSecret === false ? 'VERIFIED' : 'PRESENT',
        registryState: meta?.isSecret === false ? 'RESOLVED_VERIFIED' : 'OPEN',
        firstDiscoveredAt: startedAt,
        lastVerifiedAt: startedAt,
        lastVerificationResult: `المتغير موجود في بيئة التشغيل الحالية${viaAliasNote} (لا تُعرض قيمته السرية أبداً).`,
        evidence: {
          source: 'process.env (boolean check)',
          checkedAt: startedAt,
          method: 'ENV_PRESENCE_CHECK',
          actualResult: 'PRESENT_VALUE_REDACTED',
          confidence: 'HIGH',
          unableToVerifyReason: meta?.isSecret === false ? null : 'التحقق من صلاحية المفتاح الحي يتطلب استدعاء خارجياً لم يُنفذ في الفحص القرائي.',
        },
      });
    }
  }

  // INFRASTRUCTURE AUDIT ENTITY
  const infraFilesInspected = INFRASTRUCTURE_FILES.map((fp) => scanFileTracked(fp).summary);
  const infraChecks: CapabilityCheck[] = [
    {
      checkId: 'INFRA-SQLITE',
      labelAr: 'قاعدة البيانات التشغيلية SQLite (فحص قرائي)',
      labelEn: 'SQLite Database',
      status: sqliteReadOnlyVerified && allTables.length > 0 ? 'VERIFIED' : 'FAILED',
      weight: 1.5,
      category: sqliteReadOnlyVerified ? 'E_COMPLETED_VERIFIED' : 'B_PROGRAMMING_REQUIRED',
      detail: `${allTables.length} جدول · ${dbIndexesCount} فهرس · النمط=${dbJournalMode} · الحجم=${(dbFileSizeBytes / (1024 * 1024)).toFixed(2)} MB · فتح قرائي=${sqliteReadOnlyVerified ? 'نعم' : 'لا'}.`,
      evidence: {
        source: opDbPath,
        checkedAt: startedAt,
        method: 'SQLITE_READONLY',
        actualResult: `tables=${allTables.length}, indexes=${dbIndexesCount}, wal=${dbJournalMode}, readonly=${sqliteReadOnlyVerified}`,
        confidence: 'HIGH',
      },
    },
    {
      checkId: 'INFRA-PG-ENV',
      labelAr: 'تهيئة PostgreSQL للتخزين المزدوج الدائم',
      labelEn: 'PostgreSQL Dual Persistence',
      status: checkEnvPresenceOnly('DATABASE_URL').present ? 'PARTIAL' : 'MISSING',
      weight: 1.2,
      category: checkEnvPresenceOnly('DATABASE_URL').present ? 'D_CONFIGURATION_REQUIRED' : 'A_USER_ACTION_REQUIRED',
      detail: checkEnvPresenceOnly('DATABASE_URL').present
        ? 'DATABASE_URL مضبوط محلياً (NOT_VERIFIED: لم يُجرَ SELECT 1 حي من الفاحص القرائي — تحقق عبر /api/persistence/postgres-selftest).'
        : 'NOT_CONFIGURED: DATABASE_URL غير موجود في البيئة الحالية (فحص محلي فقط ولا يمثل حالة PostgreSQL على Render).',
      evidence: {
        source: 'process.env (DATABASE_URL)',
        checkedAt: startedAt,
        method: 'ENV_PRESENCE_CHECK',
        actualResult: checkEnvPresenceOnly('DATABASE_URL').present ? 'NOT_VERIFIED' : 'NOT_CONFIGURED',
        confidence: 'HIGH',
      },
    },
    {
      checkId: 'INFRA-CORE-FILES',
      labelAr: 'ملفات البنية الأساسية (Frontend / Backend / Security)',
      labelEn: 'Core Platform Files',
      status: infraFilesInspected.every((f) => f.exists) ? 'VERIFIED' : 'PARTIAL',
      weight: 1.2,
      category: infraFilesInspected.every((f) => f.exists) ? 'E_COMPLETED_VERIFIED' : 'B_PROGRAMMING_REQUIRED',
      detail: `${infraFilesInspected.filter((f) => f.exists).length}/${infraFilesInspected.length} ملف أساسي موجود.`,
      evidence: {
        source: 'Workspace filesystem',
        checkedAt: startedAt,
        method: 'FILE_INSPECTION',
        actualResult: `present=${infraFilesInspected.filter((f) => f.exists).length}/${infraFilesInspected.length}`,
        confidence: 'HIGH',
      },
    },
    {
      checkId: 'INFRA-CONN',
      labelAr: 'فحوصات الاتصال الخارجية المسجلة (connectivity_checks)',
      labelEn: 'Connectivity Probes Snapshot',
      status:
        connectivityRows.length === 0
          ? 'UNKNOWN'
          : connectivityRows.every((r) => String(r.connection_status) === 'CONNECTED')
            ? 'CONNECTED'
            : 'DEGRADED',
      weight: 1.3,
      category:
        connectivityRows.some((r) => String(r.connection_status) !== 'CONNECTED')
          ? 'C_EXTERNAL_SERVICE_REQUIRED'
          : 'E_COMPLETED_VERIFIED',
      detail: `${connectivityRows.filter((r) => String(r.connection_status) === 'CONNECTED').length}/${connectivityRows.length} خدمة متصلة وفق آخر فحص مسجل.`,
      evidence: {
        source: 'SQLite connectivity_checks',
        checkedAt: startedAt,
        method: 'SQLITE_READONLY',
        actualResult: `connected=${connectivityRows.filter((r) => String(r.connection_status) === 'CONNECTED').length}/${connectivityRows.length}`,
        confidence: 'HIGH',
      },
    },
    {
      checkId: 'INFRA-SESSION-SECRET',
      labelAr: 'متغير SESSION_SECRET لتوقيع جلسات الإنتاج',
      labelEn: 'SESSION_SECRET Env',
      status: checkEnvPresenceOnly('SESSION_SECRET').present ? 'PRESENT' : 'MISSING',
      weight: 1.0,
      category: checkEnvPresenceOnly('SESSION_SECRET').present ? 'E_COMPLETED_VERIFIED' : 'A_USER_ACTION_REQUIRED',
      detail: checkEnvPresenceOnly('SESSION_SECRET').present
        ? 'SESSION_SECRET مضبوط في بيئة التشغيل.'
        : 'SESSION_SECRET غير مضبوط (يُستخدم مفتاح داخلي محفوظ في SQLite احتياطياً — يُوصى بضبطه للإنتاج).',
      evidence: {
        source: 'process.env (SESSION_SECRET)',
        checkedAt: startedAt,
        method: 'ENV_PRESENCE_CHECK',
        actualResult: checkEnvPresenceOnly('SESSION_SECRET').present ? 'PRESENT' : 'MISSING',
        confidence: 'HIGH',
      },
    },
  ];

  // Record root causes from real observed evidence!
  const standbyConn = connectivityRows.filter((r) => String(r.connection_status) !== 'CONNECTED');
  if (standbyConn.length > 0) {
    const names = standbyConn.map((r) => String(r.service_key));
    const sampleErr = redactSecrets(String(standbyConn[0]?.last_error || 'غير متصل'));
    const unifiedActive = connectivityRows.some(
      (r) =>
        (r.service_key === 'market_data_api' || r.service_key === 'historical_data_api') &&
        String(r.connection_status) === 'CONNECTED'
    );
    rootCauses.push({
      findingId: 'RC-CONNECTIVITY-STANDBY',
      titleAr: 'خدمات اتصال خارجية في وضع STANDBY / غير متصلة',
      severity: 'MEDIUM',
      directCauseAr: `الخدمات (${names.join('، ')}) ليست في حالة CONNECTED: ${sampleErr}.`,
      rootCauseAr: 'رفض اتصال WebSocket من طرف المزود (مثل HTTP 530 من Deriv) أو غياب بيانات اعتماد/رابط خدمة خارجية.',
      evidenceList: standbyConn.map((r) => `${r.service_key}: ${r.connection_status} — ${redactSecrets(String(r.last_error || ''))}`),
      affectedFiles: ['server/engines/derivEngine.ts', 'server/engines/connectivityProbeEngine.ts'],
      affectedEmployees: ['EMP-004', 'EMP-013'],
      affectedDirectors: ['MGR-001', 'MGR-003'],
      ceoImpactAr: 'يعمل النظام على المصدر البديل المجاني (Yahoo/biquote) دون انقطاع كلي لكن بدقة وسيط أقل.',
      institutionImpactAr: 'تأخر التحقق المباشر من تغذية الوسيط وعدم اكتمال الربط الحي الكامل.',
      proposedSolutionAr: unifiedActive
        ? 'المركز الموحد للذهب متصل ويعوّض تغذية السوق تلقائياً؛ يمكن مراجعة اتصال Deriv أو توفير MT5_BRIDGE_URL لتنفيذ الوسيط.'
        : 'مراجعة استجابة Deriv من شبكة الإنتاج أو توفير MT5 Bridge بديلة عند الحاجة.',
      blockingRequirements: unifiedActive ? ['DERIV_API_TOKEN', 'MT5_BRIDGE_URL'] : ['DERIV_API_TOKEN', 'MT5_BRIDGE_URL'],
      discoveredAt: startedAt,
    });
  }

  const disconnectedEmp009 = emp009Sources.filter((s) => String(s.connection_status) !== 'CONNECTED' && String(s.connection_status) !== 'LIVE');
  if (disconnectedEmp009.length > 0) {
    const neededKeys = Array.from(
      new Set(disconnectedEmp009.map((s) => (s.env_key_name ? String(s.env_key_name) : null)).filter(Boolean) as string[])
    );
    rootCauses.push({
      findingId: 'RC-EMP009-SOURCES',
      titleAr: 'مصادر الاقتصاد الكلي في EMP-009 غير متصلة في قاعدة التطوير',
      severity: 'HIGH',
      directCauseAr: `${disconnectedEmp009.length}/${emp009Sources.length} مصدر في جدول emp009_sources حالته NOT_CONNECTED.`,
      rootCauseAr: `غياب مفاتيح API (${neededKeys.join('، ')}) في بيئة التشغيل الحالية أو تشغيل وضع OFFLINE_BUILD_MODE.`,
      evidenceList: disconnectedEmp009.map((s) => `${s.source_id}: ${s.connection_status} (key=${s.env_key_name || 'PUBLIC'})`),
      affectedFiles: ['EMP_009/src/adapters/macroAdapters.ts', 'EMP_009/src/integrations/contracts.ts'],
      affectedEmployees: ['EMP-009'],
      affectedDirectors: ['MGR-001'],
      ceoImpactAr: 'تصل تقارير الاقتصاد الكلي إلى CEO-001 لكنها تعتمد على بيانات غير حية أو محدودة.',
      institutionImpactAr: 'انخفاض دقة تقييم نظام الفائدة الحقيقية والدولار في قرارات المؤسسة.',
      proposedSolutionAr: 'ضبط المفاتيح المجانية الرسمية (FRED/BLS/BEA) وتعطيل وضع OFFLINE عند النشر مع إعادة اختبار المصادر العامة.',
      blockingRequirements: neededKeys,
      discoveredAt: startedAt,
    });
  }

  if (emp009BlockedPeers.length > 0) {
    const peers = Array.from(new Set(emp009BlockedPeers.map((p) => p.peer_id)));
    rootCauses.push({
      findingId: 'RC-EMP009-PEER-BLOCKED',
      titleAr: 'عقود التكامل بين EMP-009 وكل من EMP-014 وEMP-015 بحالة BLOCKED',
      severity: 'MEDIUM',
      directCauseAr: `سجل emp009_integration_messages يحتوي على عقود بحالة BLOCKED للوحدات: ${peers.join('، ')}.`,
      rootCauseAr: 'العقود مجمّدة عمداً داخل EMP_009/src/integrations/contracts.ts بانتظار تعريف نقاط اتصال مخصصة وحماية اختبار العقد القائم.',
      evidenceList: emp009BlockedPeers.slice(0, 4).map((p) => `${p.peer_id}: ${p.delivery_status} — ${p.summary}`),
      affectedFiles: ['EMP_009/src/integrations/contracts.ts'],
      affectedEmployees: ['EMP-009', 'EMP-014', 'EMP-015'],
      affectedDirectors: ['MGR-001', 'MGR-004'],
      ceoImpactAr: 'تأثير محدود: لا يوقف الترابط المركزي لكن يؤخر تكامل الاقتصاد الكلي مع التدقيق والاختبار الآلي.',
      institutionImpactAr: 'عدم اكتمال تغذية EMP-014 وEMP-015 ببيانات الاقتصاد الكلي عبر عقد EMP-009 المباشر.',
      proposedSolutionAr: 'بعد قرارك، يتم تصميم نقاط عقد رسمية بين EMP-009 وEMP-014/EMP-015 وتحديث اختبار العقد المرتبط.',
      blockingRequirements: ['DECISION_EMP009_PEER_CONTRACTS'],
      discoveredAt: startedAt,
    });
  }

  if (!checkEnvPresenceOnly('DATABASE_URL').present) {
    rootCauses.push({
      findingId: 'RC-POSTGRES-MISSING',
      titleAr: 'غياب رابط PostgreSQL (DATABASE_URL) في بيئة التشغيل الحالية',
      severity: 'CRITICAL',
      directCauseAr: 'المتغير DATABASE_URL غير مضبوط في بيئة التشغيل المحلية.',
      rootCauseAr: 'عدم ربط خدمة PostgreSQL خارجية في متغيرات البيئة الحالية، ما يجعل التشغيل يعتمد على SQLite المحلي فقط.',
      evidenceList: ['process.env.DATABASE_URL: MISSING'],
      affectedFiles: ['server/persistence/postgresStore.ts', 'server/persistence/mindLearningPostgres.ts'],
      affectedEmployees: ['EMP-005'],
      affectedDirectors: ['MGR-002', 'MGR-004'],
      ceoImpactAr: 'خطر فقدان المزامنة السحابية المزدوجة في حال إعادة بناء الحاوية دون قرص دائم.',
      institutionImpactAr: 'توقف المزامنة الدائمة بين SQLite وPostgreSQL محلياً.',
      proposedSolutionAr: 'إضافة DATABASE_URL لقاعدة PostgreSQL آمنة في إعدادات بيئة الإنتاج (Secrets).',
      blockingRequirements: ['DATABASE_URL'],
      discoveredAt: startedAt,
    });
  }

  if (recentErrorRegistryCount > 0) {
    rootCauses.push({
      findingId: 'RC-ERROR-REGISTRY',
      titleAr: `رُصد ${recentErrorRegistryCount} سجل في جدول error_registry`,
      severity: 'MEDIUM',
      directCauseAr: `جدول error_registry يحتوي على ${recentErrorRegistryCount} خطأ تاريخي أو حالي.`,
      rootCauseAr: 'تحتاج السجلات المفتوحة إلى مراجعة فرز يدوي للتفريق بين أخطاء سابقة وأخطاء ما زالت نشطة.',
      evidenceList: recentSysErrors.slice(0, 5).map((e) => `${e.severity}: ${e.category} — ${redactSecrets(String(e.title || e.details || ''))}`),
      affectedFiles: ['server/db.ts'],
      affectedEmployees: [],
      affectedDirectors: ['MGR-004'],
      ceoImpactAr: 'وضوح جزئي لحالة الأخطاء حتى يتم فرز السجل.',
      institutionImpactAr: 'قد تخفي السجلات القديمة أخطاء حديثة مهمة.',
      proposedSolutionAr: 'مراجعة سجل الأخطاء من صفحة التدقيق والجودة وتوثيق حالة كل خطأ دون حذف التاريخ.',
      blockingRequirements: [],
      discoveredAt: startedAt,
    });
  }

  entities.push({
    entityId: 'INFRA-CORE',
    tier: 'INFRASTRUCTURE',
    nameAr: 'البنية التحتية والخدمات الأساسية',
    nameEn: 'PLATFORM INFRASTRUCTURE',
    roleTitle: 'Frontend · Backend · SQLite · PostgreSQL · Auth · Security',
    supervisorId: null,
    subordinates: [],
    operationalStatusRaw: sqliteReadOnlyVerified ? 'OPERATIONAL' : 'DEGRADED',
    implementationStatusRaw: 'IMPLEMENTED',
    testStatusRaw: 'READ_ONLY_VERIFIED',
    approvalStatusRaw: 'AUDIT_OBSERVED',
    overallStatus: summarizeOverallStatus(infraChecks),
    readOnlyBoundary: true,
    readiness: computeReadinessFromChecks(infraChecks),
    responsibilities: ['استضافة واجهة React وواجهة Express', 'إدارة SQLite وPostgreSQL', 'المصادقة والجلسات والأمان', 'مراقبة الاتصال الخارجي'],
    permissions: ['READ_ONLY_INFRA_AUDIT'],
    enginesCount: infraFilesInspected.filter((f) => f.exists).length,
    filesInspected: infraFilesInspected,
    databaseTables: [
      { table: `ALL_SQLITE_TABLES (${allTables.length})`, exists: allTables.length > 0, rowCount: allTables.length },
      { table: 'agent_messages', exists: allTables.includes('agent_messages'), rowCount: totalAgentMessages },
      { table: 'dead_letter_queue', exists: allTables.includes('dead_letter_queue'), rowCount: totalDlq },
      { table: 'tasks', exists: allTables.includes('tasks'), rowCount: totalTasks },
      { table: 'error_registry', exists: allTables.includes('error_registry'), rowCount: recentErrorRegistryCount },
    ],
    envVars: ['DATABASE_URL', 'SESSION_SECRET', 'OFFLINE_BUILD_MODE', 'SUPREME_GOLD_DB_PATH', 'GEMINI_API_KEY'].map((e) =>
      buildEnvEntry(e, Array.from(envBeneficiaries.get(e) || ['INFRA-CORE']).sort())
    ),
    dataSources: connectivityRows.map((c) => ({
      sourceId: String(c.service_key),
      providerName: String(c.service_name || c.service_key),
      ownerUnit: 'INFRA-CORE',
      connectionStatus: mapRawConnectionStatus(String(c.connection_status)),
      rawStatus: String(c.connection_status),
      envVarName: null,
      envVarPresent: null,
      officialUrl: null,
      lastRetrievalAt: c.last_successful_check ? String(c.last_successful_check) : null,
      lastHttpStatus: null,
      notes: redactSecrets(String(c.last_error || c.data_freshness || '')),
      evidence: {
        source: `SQLite connectivity_checks (${String(c.service_key)})`,
        checkedAt: startedAt,
        method: 'SQLITE_READONLY',
        actualResult: `status=${String(c.connection_status)} · health=${String(c.health_status)} · latency=${String(c.latency_ms)}ms`,
        confidence: 'HIGH',
      },
    })),
    peerConnections: [],
    checks: infraChecks,
    gapsSummaryAr: infraChecks.filter((c) => c.status === 'MISSING' || c.status === 'DEGRADED').map((c) => c.labelAr),
    unverifiedItemsAr: ['لا يفحص هذا المركز موارد الاستضافة الفعلية أو أرصدة المزودين أو إعدادات لوحة Render.'],
    lastScannedAt: startedAt,
    taskCountLive: totalTasks,
  });

  // SELF-AUDIT OF THIS NEW DEPARTMENT (Section 10)
  const selfFiles = resolveFileList('audit-intelligence', 30).map((fp) => scanFileTracked(fp).summary);
  const selfAudit: SelfAuditReport = {
    auditedAt: startedAt,
    modulePath: 'audit-intelligence/',
    isolatedDbPath: AUDIT_DB_PATH,
    readOnlyOnOperationalDb: sqliteReadOnlyVerified,
    externalAiCallsUsed: 0,
    capabilitiesPresent: [
      'فحص قرائي فقط لقاعدة بيانات SQLite التشغيلية (مع enforced readonly)',
      'تخزين نتائج الفحص وسجل المهام في قاعدة بيانات معزولة تماماً',
      'كشف وجود متغيرات البيئة (Boolean فقط) دون كشف أو حفظ أي سر',
      'تخزين مؤقت ذكي للملفات عبر SHA-256 وmtime لترشيد الموارد',
      'منع تكرار المتطلبات المشتركة في مركز MY REQUIRED ACTIONS',
      'فحص بصمة الملفات المحمية لإثبات عدم المساس بالأنظمة الثلاثة المستقلة',
    ],
    missingFunctions: [
      'التحقق الحي (Live Ping) من صلاحية مفاتيح API وحصصها دون كشف الأسرار (معلق التزاماً بعدم إجراء اتصالات خارجية)',
      'قراءة متغيرات الإنتاج مباشرة من Render API',
      'تحليل AST الكامل لاستدعاءات الدوال عبر المشروع بدلاً من التحليل النصي السريع (Regex)',
      'تنفيذ اختبارات وحدات الموظفين تلقائياً داخل بيئة معزولة كجزء من الفحص الشامل',
    ],
    inaccessibleSources: unaccessibleSystems.map((u) => u.target),
    technicalConstraints: [
      'يعمل بصلاحية READ-ONLY كاملة تجاه الأنظمة المؤسسية القائمة ولا يستطيع إصلاح أو تعديل أي كود.',
      'يعتمد على دقة البيانات المخزنة في SQLite وحالة ملفات المشروع المحلية فقط.',
      'يُقدَّر حجم استهلاك AI الخارجي بـ 0 لأن المركز يعمل تحليلياً محلياً بالكامل.',
    ],
    requiredTests: [
      'اختبار إثبات عدم كشف أي سر أو قيمة API Key في التقارير أو التصدير',
      'اختبار إثبات فتح SQLite التشغيلي بوضع readonly فقط',
      'اختبار منع التكرار في MY REQUIRED ACTIONS',
      'اختبار استمرارية Task IDs عبر إعادة الفحص',
      'اختبار صلاحيات RBAC على نقاط REST API الجديدة',
    ],
    diagnosticWeaknesses: [
      'كشف علامات TODO/NOT_IMPLEMENTED نصياً قد يُظهر إيجابيات كاذبة إذا وردت داخل تعليقات توثيقية.',
      'لا يميز بين API Key مضبوط بصلاحية منتهية وAPI Key فعال ما لم يُجرَ اتصال حي معتمد.',
    ],
    programmingNeeds: [
      'إضافة محلل AST اختياري (TypeScript Compiler API) لرفع دقة تتبع الاعتماديات وتقارير الهندسة.',
      'إضافة موصل اختياري للقراءة فقط لفحص حالة Render Deployment عند موافقة الإدارة.',
    ],
    integrationNeeds: [
      'نقطة تحقق اختيارية وآمنة للقراءة فقط لاختبار استجابة كل مصدر خارجي عند طلب المستخدم الصريح.',
    ],
    protectionIntegrityStatus: protectionIntegrity.status,
    changedProtectedFiles: protectionIntegrity.changedFiles,
  };

  entities.push({
    entityId: 'AUDIT-SELF',
    tier: 'SELF_AUDIT',
    nameAr: 'مركز الذكاء المؤسسي للفحص والتشخيص (فحص ذاتي)',
    nameEn: 'SUPREME AUTONOMOUS INSTITUTIONAL AUDIT INTELLIGENCE',
    roleTitle: 'Read-Only Institutional Diagnosis & Requirements Center',
    supervisorId: null,
    subordinates: [],
    operationalStatusRaw: 'READ_ONLY_ACTIVE',
    implementationStatusRaw: 'IMPLEMENTED',
    testStatusRaw: 'PENDING_SUITE_RUN',
    approvalStatusRaw: 'SELF_AUDITED',
    overallStatus: protectionIntegrity.status === 'CHANGES_DETECTED' ? 'DEGRADED' : 'PARTIAL',
    readOnlyBoundary: true,
    readiness: computeReadinessFromChecks([
      {
        checkId: 'SELF-RO',
        labelAr: 'إنفاذ القراءة فقط على القاعدة التشغيلية',
        labelEn: 'Operational DB Read-Only Enforcement',
        status: sqliteReadOnlyVerified ? 'VERIFIED' : 'FAILED',
        weight: 1.5,
        category: 'E_COMPLETED_VERIFIED',
        detail: sqliteReadOnlyVerified ? 'مفعل على مستوى محرك SQLite.' : 'غير مفعل.',
        evidence: { source: 'better-sqlite3 readonly flag', checkedAt: startedAt, method: 'INTERNAL_SELF_CHECK', actualResult: String(sqliteReadOnlyVerified), confidence: 'HIGH' },
      },
      {
        checkId: 'SELF-ISOLATION',
        labelAr: 'عزل قاعدة بيانات الفحص عن التشغيل',
        labelEn: 'Isolated Audit Database',
        status: 'VERIFIED',
        weight: 1.2,
        category: 'E_COMPLETED_VERIFIED',
        detail: `قاعدة البيانات المعزولة: ${AUDIT_DB_PATH}`,
        evidence: { source: AUDIT_DB_PATH, checkedAt: startedAt, method: 'INTERNAL_SELF_CHECK', actualResult: 'ISOLATED', confidence: 'HIGH' },
      },
      {
        checkId: 'SELF-LIVE-KEYS',
        labelAr: 'التحقق الحي من صلاحية المفاتيح الخارجية',
        labelEn: 'Live Key Quota Verification',
        status: 'UNKNOWN',
        weight: 1.0,
        category: 'F_BLOCKED_UNKNOWN',
        detail: 'غير مفعّل لحماية الأسرار والموارد ومنع الاتصالات غير المصرح بها.',
        evidence: { source: 'Design constraint', checkedAt: startedAt, method: 'INTERNAL_SELF_CHECK', actualResult: 'NOT_PERFORMED', confidence: 'INSUFFICIENT', unableToVerifyReason: 'مقيّد بوضع القراءة فقط.' },
      },
      {
        checkId: 'SELF-AST',
        labelAr: 'التحليل البنيوي AST للدوال المتقاطعة',
        labelEn: 'AST Static Analysis',
        status: 'MISSING',
        weight: 0.8,
        category: 'B_PROGRAMMING_REQUIRED',
        detail: 'يعتمد حالياً على فحص Regex سريع وليس محلل AST كامل.',
        evidence: { source: 'institutionalScanner.ts', checkedAt: startedAt, method: 'INTERNAL_SELF_CHECK', actualResult: 'REGEX_ONLY', confidence: 'HIGH' },
      },
    ]),
    responsibilities: ['الفحص الشامل والتشخيص فقط دون تعديل أو إصلاح أي نظام قائم'],
    permissions: ['READ_ONLY_AUDIT'],
    enginesCount: selfFiles.filter((f) => f.exists).length,
    filesInspected: selfFiles,
    databaseTables: [{ table: 'institutional_audit_intelligence.db (isolated)', exists: true, rowCount: null }],
    envVars: [],
    dataSources: [],
    peerConnections: [],
    checks: [],
    gapsSummaryAr: selfAudit.missingFunctions,
    unverifiedItemsAr: selfAudit.diagnosticWeaknesses,
    lastScannedAt: startedAt,
    taskCountLive: 0,
  });

  // Aggregate final requirements list (with placeholder taskId replaced by persistent store IDs!)
  const rawRequirements: RequirementItem[] = Array.from(requirementsByKey.values()).map((r, i) => ({
    ...r,
    taskId: `AUD-TMP-${i + 1}`,
  }));

  // Compute institutional summary metrics strictly from real entities & checks
  const empEntities = entities.filter((e) => e.tier === 'EMPLOYEE');
  const mgrEntities = entities.filter((e) => e.tier === 'DIRECTOR');
  const ceoEntity = entities.find((e) => e.tier === 'EXECUTIVE');
  const protEntities = entities.filter((e) => e.tier === 'PROTECTED_SYSTEM');

  const allFileSummaries = new Map<string, FileInspectionSummary>();
  for (const e of entities) {
    for (const f of e.filesInspected) {
      allFileSummaries.set(f.path, f);
    }
  }
  const uniqueFiles = Array.from(allFileSummaries.values());
  const functionalFiles = uniqueFiles.filter((f) => f.exists && f.stubOrBlockedMarkers.length === 0).length;
  const missingOrPartialFiles = uniqueFiles.filter((f) => !f.exists || f.stubOrBlockedMarkers.length > 0).length;

  const scorableEntities = entities.filter(
    (e) => (e.tier === 'EMPLOYEE' || e.tier === 'DIRECTOR' || e.tier === 'EXECUTIVE') && e.readiness.scorePct !== null
  );
  const institutionalReadinessPct =
    scorableEntities.length > 0
      ? Math.round(scorableEntities.reduce((acc, e) => acc + (e.readiness.scorePct || 0), 0) / scorableEntities.length)
      : null;

  const completedAt = new Date().toISOString();
  const runSummary: AuditRunSummary = {
    runId,
    mode,
    startedAt,
    completedAt,
    durationMs: Math.max(0, Date.now() - startedMs),
    employeesScanned: empEntities.length,
    directorsScanned: mgrEntities.length,
    ceoStatus: ceoEntity?.overallStatus || 'UNKNOWN',
    protectedSystemsScanned: protEntities.length,
    enginesOrFilesScanned: uniqueFiles.length,
    enginesFunctional: functionalFiles,
    enginesMissingOrPartial: missingOrPartialFiles,
    errorsDiscovered: rootCauses.length + engineeringReports.length,
    userActionCount: rawRequirements.filter((r) => r.registryState !== 'NOT_REQUIRED' && r.category === 'A_USER_ACTION_REQUIRED').length,
    programmingCount: rawRequirements.filter((r) => r.registryState !== 'NOT_REQUIRED' && r.category === 'B_PROGRAMMING_REQUIRED').length,
    externalServiceCount: rawRequirements.filter((r) => r.registryState !== 'NOT_REQUIRED' && r.category === 'C_EXTERNAL_SERVICE_REQUIRED').length,
    configurationCount: rawRequirements.filter((r) => r.registryState !== 'NOT_REQUIRED' && r.category === 'D_CONFIGURATION_REQUIRED').length,
    completedVerifiedCount: rawRequirements.filter((r) => r.registryState !== 'NOT_REQUIRED' && r.category === 'E_COMPLETED_VERIFIED').length,
    blockedUnknownCount: rawRequirements.filter((r) => r.registryState !== 'NOT_REQUIRED' && r.category === 'F_BLOCKED_UNKNOWN').length,
    institutionalReadinessPct,
    institutionalReadinessLabel:
      institutionalReadinessPct === null
        ? 'NOT_ENOUGH_EVIDENCE'
        : institutionalReadinessPct >= 80
          ? 'READY'
          : institutionalReadinessPct >= 45
            ? 'PARTIAL'
            : 'CRITICAL_GAPS',
    filesReusedFromCache,
    filesFreshlyScanned,
    dbTablesCount: allTables.length,
    sqliteReadOnlyVerified,
  };

  if (opDb) {
    try {
      opDb.close();
    } catch {
      // ignore close errors
    }
  }

  const snapshot: InstitutionalAuditSnapshot = {
    run: runSummary,
    entities,
    requirements: rawRequirements,
    engineeringReports,
    rootCauses,
    dependencyEdges,
    selfAudit,
    unaccessibleSystems,
    protectionIntegrity,
  };

  return persistAuditSnapshot(snapshot);
}
