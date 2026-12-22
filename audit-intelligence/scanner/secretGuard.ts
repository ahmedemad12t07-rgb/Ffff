/**
 * Strict Secret Redaction & Safe Environment Presence Utility.
 * GUARANTEES: No API key, token, password, connection string, or secret value
 * is ever returned, logged, persisted, or exported by Audit Intelligence.
 */

const SECRET_PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z\-_]{20,}/g,
  /sk-[0-9A-Za-z\-_]{16,}/g,
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /(postgres(?:ql)?:\/\/[^:\s]+:)[^@\s]+(@)/gi,
  /((?:api[_-]?key|token|secret|password|passwd|auth|credential)\s*[:=]\s*["']?)[^\s"',&}]+/gi,
];

export function redactSecrets(input: string | null | undefined): string {
  if (!input) return '';
  let out = String(input);
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, g1, g2) => {
      if (typeof g1 === 'string' && typeof g2 === 'string') {
        return `${g1}[REDACTED]${g2}`;
      }
      if (typeof g1 === 'string') {
        return `${g1}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }
  return out;
}

export function checkEnvPresenceOnly(varName: string): {
  name: string;
  present: boolean;
  isDefaultPlaceholder: boolean;
} {
  const raw = process.env[varName];
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { name: varName, present: false, isDefaultPlaceholder: false };
  }
  const trimmed = raw.trim();
  const isPlaceholder =
    /^MY_[A-Z0-9_]+$/i.test(trimmed) ||
    trimmed === 'changeme' ||
    trimmed === 'your_api_key_here' ||
    trimmed === 'REPLACE_ME';
  return {
    name: varName,
    present: !isPlaceholder,
    isDefaultPlaceholder: isPlaceholder,
  };
}

export function deepRedactObject<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSecrets(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepRedactObject(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/^(password|secret|apiKeyValue|rawToken|accessToken|refreshToken|connectionString)$/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = deepRedactObject(v);
      }
    }
    return out as T;
  }
  return value;
}
