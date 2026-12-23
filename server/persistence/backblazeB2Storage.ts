/**
 * Backblaze B2 S3-Compatible Object Storage Adapter (Pure Node.js AWS SigV4)
 *
 * Zero external SDK dependencies. Replaces unnecessary Google Cloud Storage
 * bindings with S3-compatible object storage backed by Backblaze B2.
 *
 * Required environment variables for live activation (either naming set supported):
 *   - B2_BUCKET_NAME        (or alias EMP007_B2_BUCKET)
 *   - B2_S3_ENDPOINT        (or alias EMP007_B2_ENDPOINT, e.g. https://s3.us-west-004.backblazeb2.com)
 *   - B2_APPLICATION_KEY_ID (or alias EMP007_B2_KEY_ID)
 *   - B2_APPLICATION_KEY    (or alias EMP007_B2_APPLICATION_KEY)
 * Optional:
 *   - B2_REGION             (or alias EMP007_B2_REGION; auto-derived from s3.<region>.backblazeb2.com)
 *
 * Security controls:
 *   - HTTPS required (except explicit loopback test override)
 *   - SSRF check blocks private/link-local/loopback hosts by default
 *   - Strict S3 object key validation (no path traversal, no backslashes, no null bytes)
 *   - Path-confined temp restore directory check
 *   - Secrets are never returned or logged in status/error outputs
 *   - Explicit AbortController timeout on every request
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export interface BackblazeB2Config {
  bucketName: string;
  endpoint: string;
  region: string;
  keyId: string;
  applicationKey: string;
  timeoutMs: number;
  forcePathStyle?: boolean;
  allowLoopbackForLocalTest?: boolean;
}

export interface BackblazeB2Status {
  provider: 'BACKBLAZE_B2';
  configured: boolean;
  mode: 'BACKBLAZE_B2' | 'TEMP_LOCAL_B2_NOT_BOUND';
  bucketName: string | null;
  endpointHost: string | null;
  region: string | null;
  missingEnvVars: string[];
  credentialsPresent: {
    B2_BUCKET_NAME: boolean;
    B2_S3_ENDPOINT: boolean;
    B2_APPLICATION_KEY_ID: boolean;
    B2_APPLICATION_KEY: boolean;
  };
  aliasSources?: {
    bucket: string | null;
    endpoint: string | null;
    keyId: string | null;
    applicationKey: string | null;
  };
  validationError: string | null;
  limitation: string;
}

export interface B2UploadResult {
  ok: boolean;
  key: string;
  bucketName: string;
  sha256: string;
  sizeBytes: number;
  etag: string | null;
  httpStatus: number;
}

export interface B2DownloadResult {
  ok: boolean;
  key: string;
  bucketName: string;
  body: Buffer;
  sha256: string;
  sizeBytes: number;
  etag: string | null;
  contentType: string | null;
  httpStatus: number;
  integrityVerified: boolean | null;
}

export interface B2RestoreResult {
  ok: boolean;
  key: string;
  restoredPath: string;
  sha256: string;
  sizeBytes: number;
  integrityVerified: boolean;
}

export interface B2ConnectionCheckResult {
  ok: boolean;
  bucketName: string;
  endpointHost: string;
  httpStatus: number | null;
  errorCode?: string;
  message: string;
  latencyMs: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const EMPTY_SHA256 = crypto.createHash('sha256').update('').digest('hex');

export function sha256HexBuffer(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function deriveRegionFromEndpoint(endpointUrl: URL): string {
  const host = endpointUrl.hostname.toLowerCase();
  const b2Match = host.match(/^s3\.([a-z0-9-]+)\.backblazeb2\.com$/);
  if (b2Match) return b2Match[1];
  const s3Match = host.match(/^s3\.([a-z0-9-]+)\.amazonaws\.com$/);
  if (s3Match) return s3Match[1];
  return 'us-east-1';
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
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

export function validateB2EndpointUrl(rawEndpoint: string, allowLoopbackForLocalTest = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawEndpoint.trim());
  } catch {
    throw new Error('ERR_B2_INVALID_ENDPOINT: Endpoint must be a valid URL.');
  }
  if (allowLoopbackForLocalTest) {
    const lower = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const isLoopback = lower === '127.0.0.1' || lower === 'localhost' || lower === '::1';
    if (!isLoopback) {
      throw new Error('ERR_B2_TEST_OVERRIDE_REJECTED: Local test override only allows loopback hosts.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('ERR_B2_INVALID_SCHEME: Only HTTP/HTTPS allowed.');
    }
    return parsed;
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('ERR_B2_INSECURE_SCHEME: Backblaze B2 S3 endpoint must use HTTPS.');
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error(`ERR_B2_SSRF_BLOCKED: Private or loopback endpoint host "${parsed.hostname}" is not allowed.`);
  }
  return parsed;
}

export function validateB2ObjectKey(rawKey: string): string {
  const key = rawKey.trim();
  if (!key) {
    throw new Error('ERR_B2_INVALID_KEY: Object key cannot be empty.');
  }
  if (key.startsWith('/') || key.includes('\\') || key.includes('\0')) {
    throw new Error('ERR_B2_INVALID_KEY: Object key cannot start with "/" or contain backslashes/null bytes.');
  }
  const segments = key.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new Error('ERR_B2_PATH_TRAVERSAL_BLOCKED: Object key contains unsafe path segments.');
  }
  if (!/^[a-zA-Z0-9._\-/]{1,512}$/.test(key)) {
    throw new Error('ERR_B2_INVALID_KEY: Object key contains unsupported characters.');
  }
  return key;
}

function validateBucketName(rawBucket: string): string {
  const bucket = rawBucket.trim();
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error('ERR_B2_INVALID_BUCKET: Bucket name must be 3-63 chars of lowercase letters, digits, dots, or hyphens.');
  }
  return bucket;
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function sanitizeErrorText(raw: string, secrets: string[]): string {
  let out = String(raw || '').replace(/[\r\n]+/g, ' ').slice(0, 300);
  for (const s of secrets) {
    if (s && s.length >= 4) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  return out;
}

function readEnvWithAlias(primary: string, alias: string): { value: string; source: string | null } {
  const aliasVal = process.env[alias]?.trim();
  if (aliasVal) return { value: aliasVal, source: alias };
  const primaryVal = process.env[primary]?.trim();
  if (primaryVal) return { value: primaryVal, source: primary };
  return { value: '', source: null };
}

export function readBackblazeB2ConfigFromEnv(): BackblazeB2Config | null {
  const bucket = readEnvWithAlias('B2_BUCKET_NAME', 'EMP007_B2_BUCKET');
  const endpoint = readEnvWithAlias('B2_S3_ENDPOINT', 'EMP007_B2_ENDPOINT');
  const keyId = readEnvWithAlias('B2_APPLICATION_KEY_ID', 'EMP007_B2_KEY_ID');
  const applicationKey = readEnvWithAlias('B2_APPLICATION_KEY', 'EMP007_B2_APPLICATION_KEY');
  if (!bucket.value || !endpoint.value || !keyId.value || !applicationKey.value) {
    return null;
  }
  const parsed = validateB2EndpointUrl(endpoint.value, false);
  const safeBucket = validateBucketName(bucket.value);
  const regionEnv = readEnvWithAlias('B2_REGION', 'EMP007_B2_REGION');
  const region = regionEnv.value || deriveRegionFromEndpoint(parsed);
  const timeoutRaw = Number(process.env.B2_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(timeoutRaw) ? Math.min(30_000, Math.max(1_000, timeoutRaw)) : DEFAULT_TIMEOUT_MS;
  return {
    bucketName: safeBucket,
    endpoint: parsed.origin,
    region,
    keyId: keyId.value,
    applicationKey: applicationKey.value,
    timeoutMs,
    forcePathStyle: true,
    allowLoopbackForLocalTest: false,
  };
}

export function getBackblazeB2Status(): BackblazeB2Status {
  const bucket = readEnvWithAlias('B2_BUCKET_NAME', 'EMP007_B2_BUCKET');
  const endpoint = readEnvWithAlias('B2_S3_ENDPOINT', 'EMP007_B2_ENDPOINT');
  const keyId = readEnvWithAlias('B2_APPLICATION_KEY_ID', 'EMP007_B2_KEY_ID');
  const applicationKey = readEnvWithAlias('B2_APPLICATION_KEY', 'EMP007_B2_APPLICATION_KEY');
  const regionEnv = readEnvWithAlias('B2_REGION', 'EMP007_B2_REGION');

  const presence = {
    B2_BUCKET_NAME: Boolean(bucket.value),
    B2_S3_ENDPOINT: Boolean(endpoint.value),
    B2_APPLICATION_KEY_ID: Boolean(keyId.value),
    B2_APPLICATION_KEY: Boolean(applicationKey.value),
  };
  const aliasSources = {
    bucket: bucket.source,
    endpoint: endpoint.source,
    keyId: keyId.source,
    applicationKey: applicationKey.source,
  };
  const missingEnvVars = (Object.keys(presence) as Array<keyof typeof presence>).filter((k) => !presence[k]);
  if (missingEnvVars.length > 0) {
    return {
      provider: 'BACKBLAZE_B2',
      configured: false,
      mode: 'TEMP_LOCAL_B2_NOT_BOUND',
      bucketName: bucket.value || null,
      endpointHost: null,
      region: regionEnv.value || null,
      missingEnvVars,
      credentialsPresent: presence,
      aliasSources,
      validationError: null,
      limitation: `Backblaze B2 S3 storage is not bound (missing: ${missingEnvVars.join(', ')}; aliases EMP007_B2_BUCKET/ENDPOINT/KEY_ID/APPLICATION_KEY are also supported). Files are stored safely on local path-confined storage.`,
    };
  }
  try {
    const cfg = readBackblazeB2ConfigFromEnv()!;
    const host = new URL(cfg.endpoint).hostname;
    return {
      provider: 'BACKBLAZE_B2',
      configured: true,
      mode: 'BACKBLAZE_B2',
      bucketName: cfg.bucketName,
      endpointHost: host,
      region: cfg.region,
      missingEnvVars: [],
      credentialsPresent: presence,
      aliasSources,
      validationError: null,
      limitation: 'Backblaze B2 S3-compatible bucket configured; local path-confined mirror retained for offline determinism.',
    };
  } catch (err) {
    const message = sanitizeErrorText(err instanceof Error ? err.message : String(err), [
      applicationKey.value,
      keyId.value,
    ]);
    return {
      provider: 'BACKBLAZE_B2',
      configured: false,
      mode: 'TEMP_LOCAL_B2_NOT_BOUND',
      bucketName: bucket.value || null,
      endpointHost: null,
      region: regionEnv.value || null,
      missingEnvVars: [],
      credentialsPresent: presence,
      aliasSources,
      validationError: message,
      limitation: `Backblaze B2 configuration invalid (${message}); continuing safely on local path-confined storage.`,
    };
  }
}

function buildAwsSigV4Headers(params: {
  method: string;
  url: URL;
  region: string;
  keyId: string;
  applicationKey: string;
  payloadHash: string;
  extraHeaders?: Record<string, string>;
  nowDate?: Date;
}): Record<string, string> {
  const now = params.nowDate ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const service = 's3';

  const canonicalUri = params.url.pathname
    .split('/')
    .map((seg) => encodeRfc3986(seg))
    .join('/');

  const sortedQuery = Array.from(params.url.searchParams.entries())
    .sort(([aKey, aVal], [bKey, bVal]) => (aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey)))
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join('&');

  const headerMap: Record<string, string> = {
    host: params.url.host,
    'x-amz-content-sha256': params.payloadHash,
    'x-amz-date': amzDate,
  };
  if (params.extraHeaders) {
    for (const [k, v] of Object.entries(params.extraHeaders)) {
      headerMap[k.toLowerCase()] = v.trim();
    }
  }

  const sortedHeaderKeys = Object.keys(headerMap).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headerMap[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    params.method.toUpperCase(),
    canonicalUri || '/',
    sortedQuery,
    canonicalHeaders,
    signedHeaders,
    params.payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256HexBuffer(canonicalRequest)].join('\n');

  const kDate = hmacSha256(`AWS4${params.applicationKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, params.region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${params.keyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    ...headerMap,
    authorization,
  };
}

export class BackblazeB2StorageClient {
  private readonly cfg: BackblazeB2Config;
  private readonly endpointUrl: URL;

  constructor(config: BackblazeB2Config) {
    const endpointUrl = validateB2EndpointUrl(config.endpoint, Boolean(config.allowLoopbackForLocalTest));
    const bucketName = validateBucketName(config.bucketName);
    if (!config.keyId?.trim() || !config.applicationKey?.trim()) {
      throw new Error('ERR_B2_MISSING_CREDENTIALS: Application Key ID and Application Key are required.');
    }
    this.endpointUrl = endpointUrl;
    this.cfg = {
      ...config,
      bucketName,
      endpoint: endpointUrl.origin,
      region: config.region?.trim() || deriveRegionFromEndpoint(endpointUrl),
      timeoutMs: Math.min(30_000, Math.max(500, config.timeoutMs || DEFAULT_TIMEOUT_MS)),
      forcePathStyle: config.forcePathStyle !== false,
    };
  }

  private buildObjectUrl(objectKey?: string): URL {
    const base = new URL(this.endpointUrl.origin);
    if (objectKey) {
      const safeKey = validateB2ObjectKey(objectKey);
      base.pathname = `/${this.cfg.bucketName}/${safeKey}`;
    } else {
      base.pathname = `/${this.cfg.bucketName}`;
    }
    return base;
  }

  private async sendSigned(
    method: 'HEAD' | 'PUT' | 'GET' | 'DELETE',
    url: URL,
    payload: Buffer | null,
    extraHeaders?: Record<string, string>
  ): Promise<Response> {
    const payloadHash = payload ? sha256HexBuffer(payload) : EMPTY_SHA256;
    const headers = buildAwsSigV4Headers({
      method,
      url,
      region: this.cfg.region,
      keyId: this.cfg.keyId,
      applicationKey: this.cfg.applicationKey,
      payloadHash,
      extraHeaders,
    });
    // Node fetch manages Host automatically from URL; omit manual host header to avoid mismatches in undici
    delete headers.host;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs);
    try {
      return await fetch(url.toString(), {
        method,
        headers,
        body: payload ? new Uint8Array(payload) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const detail = sanitizeErrorText(err instanceof Error ? err.message : String(err), [
        this.cfg.applicationKey,
        this.cfg.keyId,
      ]);
      throw new Error(
        isAbort
          ? `ERR_B2_TIMEOUT: Backblaze B2 ${method} timed out after ${this.cfg.timeoutMs}ms.`
          : `ERR_B2_NETWORK: Backblaze B2 ${method} failed (${detail}).`
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async checkConnection(): Promise<B2ConnectionCheckResult> {
    const started = Date.now();
    const url = this.buildObjectUrl();
    try {
      const resp = await this.sendSigned('HEAD', url, null);
      const latencyMs = Date.now() - started;
      if (resp.ok) {
        return {
          ok: true,
          bucketName: this.cfg.bucketName,
          endpointHost: this.endpointUrl.hostname,
          httpStatus: resp.status,
          message: `Bucket "${this.cfg.bucketName}" reachable and authorized.`,
          latencyMs,
        };
      }
      if (resp.status === 401 || resp.status === 403) {
        return {
          ok: false,
          bucketName: this.cfg.bucketName,
          endpointHost: this.endpointUrl.hostname,
          httpStatus: resp.status,
          errorCode: 'ERR_B2_UNAUTHORIZED',
          message: `Access denied (HTTP ${resp.status}) to bucket "${this.cfg.bucketName}". Verify key permissions.`,
          latencyMs,
        };
      }
      if (resp.status === 404) {
        return {
          ok: false,
          bucketName: this.cfg.bucketName,
          endpointHost: this.endpointUrl.hostname,
          httpStatus: resp.status,
          errorCode: 'ERR_B2_BUCKET_NOT_FOUND',
          message: `Bucket "${this.cfg.bucketName}" not found (HTTP 404).`,
          latencyMs,
        };
      }
      return {
        ok: false,
        bucketName: this.cfg.bucketName,
        endpointHost: this.endpointUrl.hostname,
        httpStatus: resp.status,
        errorCode: 'ERR_B2_HTTP_ERROR',
        message: `Bucket check failed with HTTP ${resp.status}.`,
        latencyMs,
      };
    } catch (err) {
      return {
        ok: false,
        bucketName: this.cfg.bucketName,
        endpointHost: this.endpointUrl.hostname,
        httpStatus: null,
        errorCode: err instanceof Error && err.message.startsWith('ERR_B2_TIMEOUT') ? 'ERR_B2_TIMEOUT' : 'ERR_B2_NETWORK',
        message: sanitizeErrorText(err instanceof Error ? err.message : String(err), [
          this.cfg.applicationKey,
          this.cfg.keyId,
        ]),
        latencyMs: Date.now() - started,
      };
    }
  }

  async putObject(
    objectKey: string,
    data: string | Buffer,
    contentType = 'application/octet-stream'
  ): Promise<B2UploadResult> {
    const safeKey = validateB2ObjectKey(objectKey);
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const sha256 = sha256HexBuffer(buf);
    const url = this.buildObjectUrl(safeKey);
    const resp = await this.sendSigned('PUT', url, buf, {
      'content-type': contentType,
      'x-amz-meta-sha256': sha256,
    });
    if (!resp.ok) {
      const code = resp.status === 401 || resp.status === 403 ? 'ERR_B2_UNAUTHORIZED' : 'ERR_B2_UPLOAD_FAILED';
      throw new Error(`${code}: PUT ${safeKey} failed with HTTP ${resp.status}.`);
    }
    return {
      ok: true,
      key: safeKey,
      bucketName: this.cfg.bucketName,
      sha256,
      sizeBytes: buf.byteLength,
      etag: resp.headers.get('etag'),
      httpStatus: resp.status,
    };
  }

  async getObject(objectKey: string, expectedSha256?: string): Promise<B2DownloadResult> {
    const safeKey = validateB2ObjectKey(objectKey);
    const url = this.buildObjectUrl(safeKey);
    const resp = await this.sendSigned('GET', url, null);
    if (!resp.ok) {
      const code =
        resp.status === 401 || resp.status === 403
          ? 'ERR_B2_UNAUTHORIZED'
          : resp.status === 404
            ? 'ERR_B2_NOT_FOUND'
            : 'ERR_B2_DOWNLOAD_FAILED';
      throw new Error(`${code}: GET ${safeKey} failed with HTTP ${resp.status}.`);
    }
    const arrayBuf = await resp.arrayBuffer();
    const body = Buffer.from(arrayBuf);
    const sha256 = sha256HexBuffer(body);
    const remoteExpected = expectedSha256 || resp.headers.get('x-amz-meta-sha256') || undefined;
    const integrityVerified = remoteExpected ? sha256.toLowerCase() === remoteExpected.toLowerCase() : null;
    if (integrityVerified === false) {
      throw new Error(`ERR_B2_INTEGRITY_MISMATCH: SHA-256 mismatch for "${safeKey}".`);
    }
    return {
      ok: true,
      key: safeKey,
      bucketName: this.cfg.bucketName,
      body,
      sha256,
      sizeBytes: body.byteLength,
      etag: resp.headers.get('etag'),
      contentType: resp.headers.get('content-type'),
      httpStatus: resp.status,
      integrityVerified,
    };
  }

  async deleteObject(objectKey: string): Promise<{ ok: boolean; key: string; httpStatus: number }> {
    const safeKey = validateB2ObjectKey(objectKey);
    const url = this.buildObjectUrl(safeKey);
    const resp = await this.sendSigned('DELETE', url, null);
    if (!resp.ok && resp.status !== 404) {
      const code = resp.status === 401 || resp.status === 403 ? 'ERR_B2_UNAUTHORIZED' : 'ERR_B2_DELETE_FAILED';
      throw new Error(`${code}: DELETE ${safeKey} failed with HTTP ${resp.status}.`);
    }
    return { ok: true, key: safeKey, httpStatus: resp.status };
  }

  async restoreObjectToTemp(
    objectKey: string,
    expectedSha256: string,
    tempBaseDir = os.tmpdir()
  ): Promise<B2RestoreResult> {
    const safeKey = validateB2ObjectKey(objectKey);
    const downloaded = await this.getObject(safeKey, expectedSha256);
    const baseResolved = path.resolve(tempBaseDir);
    const safeFileName = safeKey.replace(/\//g, '__');
    const restoredPath = path.resolve(baseResolved, `b2_restore_${Date.now()}_${safeFileName}`);
    if (!restoredPath.startsWith(`${baseResolved}${path.sep}`)) {
      throw new Error('ERR_B2_PATH_TRAVERSAL_BLOCKED: Refused restore outside temp base dir.');
    }
    fs.writeFileSync(restoredPath, downloaded.body);
    const diskSha256 = sha256HexBuffer(fs.readFileSync(restoredPath));
    const verified = diskSha256.toLowerCase() === expectedSha256.toLowerCase();
    if (!verified) {
      try {
        fs.unlinkSync(restoredPath);
      } catch {
        // ignore cleanup error
      }
      throw new Error('ERR_B2_RESTORE_INTEGRITY_MISMATCH: Restored file SHA-256 verification failed.');
    }
    return {
      ok: true,
      key: safeKey,
      restoredPath,
      sha256: diskSha256,
      sizeBytes: downloaded.sizeBytes,
      integrityVerified: true,
    };
  }
}

export function createBackblazeB2ClientFromEnv(): BackblazeB2StorageClient | null {
  const cfg = readBackblazeB2ConfigFromEnv();
  if (!cfg) return null;
  return new BackblazeB2StorageClient(cfg);
}
