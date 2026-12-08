import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export type Emp005ArtifactBucket = 'datasets' | 'experiments' | 'reports' | 'artifacts';

const STORAGE_ROOT = path.resolve(process.cwd(), 'EMP_005_QUANT', 'storage');

function ensureBucketDir(bucket: Emp005ArtifactBucket): string {
  const dir = path.resolve(STORAGE_ROOT, bucket);
  if (dir !== STORAGE_ROOT && !dir.startsWith(STORAGE_ROOT + path.sep)) {
    throw new Error(`SECURITY_PATH_TRAVERSAL_BLOCKED: Invalid bucket ${bucket}`);
  }
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function sanitizeArtifactName(rawName: string): string {
  const cleaned = rawName.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('..')) {
    throw new Error('SECURITY_PATH_TRAVERSAL_BLOCKED: Unsafe artifact filename.');
  }
  return cleaned;
}

export function resolveConfinedArtifactPath(bucket: Emp005ArtifactBucket, filename: string): string {
  const dir = ensureBucketDir(bucket);
  const safeName = sanitizeArtifactName(filename);
  const target = path.resolve(dir, safeName);
  if (!target.startsWith(dir + path.sep)) {
    throw new Error('SECURITY_PATH_TRAVERSAL_BLOCKED: Escaped storage directory.');
  }
  return target;
}

export function sha256Hex(input: unknown): string {
  const normalized = typeof input === 'string' ? input : JSON.stringify(input);
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

export function writeEmp005Artifact(
  bucket: Emp005ArtifactBucket,
  filename: string,
  payload: unknown
): { uri: string; absPath: string; sha256: string; bytes: number } {
  const absPath = resolveConfinedArtifactPath(bucket, filename);
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  fs.writeFileSync(absPath, text, 'utf8');
  return {
    uri: `local://EMP_005_QUANT/storage/${bucket}/${path.basename(absPath)}`,
    absPath,
    sha256: sha256Hex(text),
    bytes: Buffer.byteLength(text, 'utf8'),
  };
}

export function readEmp005Artifact(bucket: Emp005ArtifactBucket, filename: string): string {
  const absPath = resolveConfinedArtifactPath(bucket, filename);
  if (!fs.existsSync(absPath)) {
    throw new Error(`ARTIFACT_NOT_FOUND: ${bucket}/${filename}`);
  }
  return fs.readFileSync(absPath, 'utf8');
}
