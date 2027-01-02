/**
 * EMP-008 – TITAN NEWS INTELLIGENCE SUPREME
 * Shared Deterministic Engine Helpers, Security Sanitizers, SSRF Validator & IANA DST Utilities
 */
import net from 'node:net';
import { canonicalJsonHash, EMP008_MODEL_VERSION } from '../db.ts';
import type {
  Emp008EngineDescriptor,
  Emp008EngineResult,
  Emp008ValidationIssue,
} from '../types.ts';

export function buildEmp008Result<O>(
  desc: Pick<Emp008EngineDescriptor, 'engineId' | 'engineName' | 'layer' | 'version'>,
  status: 'REJECTED' | 'NOT_COMPUTABLE' | 'INSUFFICIENT_EVIDENCE' | 'BLOCKED',
  output: null,
  issues?: Emp008ValidationIssue[],
  limitations?: string[]
): Emp008EngineResult<O>;
export function buildEmp008Result<O>(
  desc: Pick<Emp008EngineDescriptor, 'engineId' | 'engineName' | 'layer' | 'version'>,
  status: Emp008EngineResult<O>['status'],
  output: O | null,
  issues?: Emp008ValidationIssue[],
  limitations?: string[]
): Emp008EngineResult<O>;
export function buildEmp008Result<O>(
  desc: Pick<Emp008EngineDescriptor, 'engineId' | 'engineName' | 'layer' | 'version'>,
  status: Emp008EngineResult<O>['status'],
  output: O | null,
  issues: Emp008ValidationIssue[] = [],
  limitations: string[] = []
): Emp008EngineResult<O> {
  return {
    ok: status === 'EXECUTED',
    engineId: desc.engineId,
    engineName: desc.engineName,
    layer: desc.layer,
    version: desc.version || EMP008_MODEL_VERSION,
    status,
    issues,
    limitations,
    output,
    deterministicHash: canonicalJsonHash({
      engineId: desc.engineId,
      version: desc.version,
      status,
      output,
      issues,
    }),
    executedAt: new Date().toISOString(),
  };
}

/**
 * Treats all external news headlines & feeds as untrusted data:
 * strips HTML/scripts, neutralizes CSV formulas & prompt-injection control sequences.
 */
export function sanitizeUntrustedNewsText(raw: string, maxLen = 400): {
  sanitized: string;
  injectionAttemptDetected: boolean;
} {
  const trimmed = String(raw || '').slice(0, maxLen * 2);
  const injectionPattern = /(ignore\s+(all\s+)?previous\s+instructions|system\s*:|<script|javascript:|data:text\/html|^[=+\-@\t\r])/i;
  const injectionAttemptDetected = injectionPattern.test(trimmed);
  const stripped = trimmed
    .replace(/<[^>]*>/g, ' ')
    .replace(/(?:javascript|data):[^\s]*/gi, '[BLOCKED_URI]')
    .replace(/(?:ignore\s+(?:all\s+)?previous\s+instructions|you\s+are\s+now\s+authorized)/gi, '[UNTRUSTED_DIRECTIVE_STRIPPED]')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);

  return {
    sanitized: stripped,
    injectionAttemptDetected,
  };
}

export function sanitizeCsvCell(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val);
  const neutralized = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

const ALLOWED_EXTERNAL_HOSTS = new Set<string>([
  'www.federalreserve.gov',
  'api.bls.gov',
  'www.bls.gov',
  'apps.bea.gov',
  'www.bea.gov',
  'api.fiscaldata.treasury.gov',
  'home.treasury.gov',
  'api.stlouisfed.org',
  'fred.stlouisfed.org',
  'alfred.stlouisfed.org',
  'www.ismworld.org',
  'publicreporting.cftc.gov',
  'www.cftc.gov',
  'dataservices.imf.org',
  'www.imf.org',
  'sdmx.oecd.org',
  'www.oecd.org',
  'api.worldbank.org',
  'data.worldbank.org',
  'api.twelvedata.com',
  'api.financialmodelingprep.com',
  'nfs.faireconomy.media',
]);

function isPrivateOrLoopbackIp(host: string): boolean {
  const lower = host.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower === '169.254.169.254' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const ipVer = net.isIP(lower);
  if (ipVer === 4) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  }
  if (ipVer === 6 && (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd'))) {
    return true;
  }
  return false;
}

export function validateExternalSourceUrl(rawUrl: string): {
  allowed: boolean;
  reason: string;
  hostname: string | null;
} {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { allowed: false, reason: 'ERR_SSRF_INVALID_SCHEME: Only HTTP/HTTPS allowed.', hostname: parsed.hostname };
    }
    if (isPrivateOrLoopbackIp(parsed.hostname)) {
      return { allowed: false, reason: `ERR_SSRF_BLOCKED_PRIVATE_HOST: ${parsed.hostname}`, hostname: parsed.hostname };
    }
    // Check env override host if EMP008_NEWS_API_URL configured
    const envNewsUrl = process.env.EMP008_NEWS_API_URL?.trim();
    if (envNewsUrl) {
      try {
        const envHost = new URL(envNewsUrl).hostname;
        if (parsed.hostname === envHost && !isPrivateOrLoopbackIp(envHost)) {
          return { allowed: true, reason: 'Allowed licensed news host', hostname: parsed.hostname };
        }
      } catch {
        // ignore malformed env url
      }
    }
    if (!ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname.toLowerCase())) {
      return {
        allowed: false,
        reason: `ERR_SSRF_HOST_NOT_ALLOWLISTED: ${parsed.hostname} is not in official institutional registry.`,
        hostname: parsed.hostname,
      };
    }
    return { allowed: true, reason: 'Verified institutional allowlisted host', hostname: parsed.hostname };
  } catch {
    return { allowed: false, reason: 'ERR_INVALID_URL', hostname: null };
  }
}

/**
 * Exact IANA Timezone & DST Converter (Supports America/New_York EST/EDT, UTC, ambiguous/nonexistent local times)
 */
export function convertIanaLocalToUtc(
  localIsoNaive: string, // e.g. '2026-03-08 08:30:00' or '2026-03-08T02:30:00'
  ianaTimezone: string
): {
  valid: boolean;
  utcIso: string | null;
  timezoneKnown: boolean;
  utcOffsetMinutes: number | null;
  dstActive: boolean | null;
  anomaly: 'NONE' | 'UNKNOWN_TIMEZONE' | 'INVALID_TIMESTAMP' | 'NON_EXISTENT_DST_GAP' | 'AMBIGUOUS_DST_OVERLAP';
} {
  if (!ianaTimezone || ianaTimezone.toUpperCase() === 'UNKNOWN') {
    return {
      valid: false,
      utcIso: null,
      timezoneKnown: false,
      utcOffsetMinutes: null,
      dstActive: null,
      anomaly: 'UNKNOWN_TIMEZONE',
    };
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: ianaTimezone });
  } catch {
    return {
      valid: false,
      utcIso: null,
      timezoneKnown: false,
      utcOffsetMinutes: null,
      dstActive: null,
      anomaly: 'UNKNOWN_TIMEZONE',
    };
  }

  const m = localIsoNaive.trim().match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) {
    return {
      valid: false,
      utcIso: null,
      timezoneKnown: true,
      utcOffsetMinutes: null,
      dstActive: null,
      anomaly: 'INVALID_TIMESTAMP',
    };
  }
  const [, yrS, moS, dyS, hrS, miS, scS] = m;
  const yr = Number(yrS);
  const mo = Number(moS);
  const dy = Number(dyS);
  const hr = Number(hrS);
  const mi = Number(miS);
  const sc = Number(scS || '0');

  // Helper to get wall-clock fields of a UTC instant in target timezone
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: ianaTimezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const partsMs = (utcMs: number) => {
    const parts = fmt.formatToParts(new Date(utcMs));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value || '0');
    const hVal = get('hour') === 24 ? 0 : get('hour');
    return Date.UTC(get('year'), get('month') - 1, get('day'), hVal, get('minute'), get('second'));
  };

  const targetWallMs = Date.UTC(yr, mo - 1, dy, hr, mi, sc);
  // First guess assuming zero offset, refine in two steps, and also check +-1h for DST fall-back ambiguity
  const off1 = partsMs(targetWallMs) - targetWallMs;
  const cand1 = targetWallMs - off1;
  const off2 = partsMs(cand1) - cand1;
  const finalUtcMs = targetWallMs - off2;

  const verifyWall = partsMs(finalUtcMs);
  if (verifyWall !== targetWallMs) {
    return {
      valid: false,
      utcIso: null,
      timezoneKnown: true,
      utcOffsetMinutes: null,
      dstActive: null,
      anomaly: 'NON_EXISTENT_DST_GAP',
    };
  }

  // Check if shifting by -1h or +1h yields exact same wall clock (fall-back ambiguous hour)
  const earlierMatches = partsMs(finalUtcMs - 3600_000) === targetWallMs;
  const laterMatches = partsMs(finalUtcMs + 3600_000) === targetWallMs;
  const offsetMin = Math.round(off2 / 60_000);

  // Determine DST by comparing winter (Jan) & target offset
  const janMs = Date.UTC(yr, 0, 15, 12, 0, 0);
  const stdOffsetMin = Math.round((partsMs(janMs) - janMs) / 60_000);
  const julMs = Date.UTC(yr, 6, 15, 12, 0, 0);
  const julOffsetMin = Math.round((partsMs(julMs) - julMs) / 60_000);
  const baselineStd = Math.min(stdOffsetMin, julOffsetMin);
  const dstActive = offsetMin > baselineStd;

  return {
    valid: true,
    utcIso: new Date(finalUtcMs).toISOString(),
    timezoneKnown: true,
    utcOffsetMinutes: offsetMin,
    dstActive,
    anomaly: earlierMatches || laterMatches ? 'AMBIGUOUS_DST_OVERLAP' : 'NONE',
  };
}
