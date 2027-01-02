import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  EXTERNAL_IMPORT_MIN_SECRET_LENGTH,
  scanSerializedTextForSecretLeaks,
  signExternalResearchImportPayload,
  verifyExternalResearchResult,
} from '../server/engines/externalResearchComputeContract.ts';

function isAllowedTargetUrl(rawUrl: string): { ok: boolean; parsed?: URL; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'INVALID_APP_BASE_URL' };
  }
  const isLocalHttp =
    parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    return { ok: false, reason: 'APP_BASE_URL_MUST_USE_HTTPS' };
  }
  return { ok: true, parsed };
}

async function main(): Promise<void> {
  const fileArgIdx = process.argv.indexOf('--file');
  const filePath = fileArgIdx !== -1 && process.argv[fileArgIdx + 1]
    ? path.resolve(process.argv[fileArgIdx + 1])
    : null;

  if (!filePath || !fs.existsSync(filePath)) {
    console.error(JSON.stringify({ ok: false, error: 'RESULT_FILE_NOT_FOUND', filePath }));
    process.exit(1);
  }

  const baseUrl = process.env.APP_BASE_URL?.trim() ?? '';
  const secret = process.env.EXTERNAL_RESEARCH_IMPORT_SECRET?.trim() ?? '';

  if (!baseUrl || !secret) {
    console.log(
      JSON.stringify({
        ok: true,
        skipped: true,
        reason: 'APP_BASE_URL_OR_EXTERNAL_RESEARCH_IMPORT_SECRET_NOT_CONFIGURED',
        note: 'Artifact upload remains active. Configure APP_BASE_URL and EXTERNAL_RESEARCH_IMPORT_SECRET in GitHub Secrets + Render Env to enable signed auto-import.',
      })
    );
    return;
  }

  if (secret.length < EXTERNAL_IMPORT_MIN_SECRET_LENGTH) {
    console.error(
      JSON.stringify({
        ok: false,
        error: `EXTERNAL_RESEARCH_IMPORT_SECRET must be at least ${EXTERNAL_IMPORT_MIN_SECRET_LENGTH} characters.`,
      })
    );
    process.exit(1);
  }

  const urlCheck = isAllowedTargetUrl(baseUrl);
  if (!urlCheck.ok || !urlCheck.parsed) {
    console.error(JSON.stringify({ ok: false, error: urlCheck.reason }));
    process.exit(1);
  }

  const rawBody = fs.readFileSync(filePath, 'utf8');
  const leaks = scanSerializedTextForSecretLeaks(rawBody);
  if (leaks.length > 0) {
    console.error(JSON.stringify({ ok: false, error: 'SECRET_SCAN_FAILED', leaks }));
    process.exit(1);
  }

  const parsedEnvelope = JSON.parse(rawBody);
  const verification = verifyExternalResearchResult(parsedEnvelope, {
    requireMatchingCodeVersion: true,
    requireLocalDatasetVerification: true,
  });
  if (!verification.valid) {
    console.error(JSON.stringify({ ok: false, error: 'PRE_UPLOAD_VERIFICATION_FAILED', errors: verification.errors }));
    process.exit(1);
  }

  const timestamp = String(Date.now());
  const nonce = `gha-${process.env.GITHUB_RUN_ID || 'local'}-${crypto.randomBytes(8).toString('hex')}`;
  const signature = signExternalResearchImportPayload({
    rawBody,
    timestamp,
    nonce,
    secret,
  });

  const targetUrl = new URL('/api/research/external-results/import', urlCheck.parsed.origin).toString();
  const res = await fetch(targetUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Research-Timestamp': timestamp,
      'X-Research-Nonce': nonce,
      'X-Research-Signature-256': signature,
      'X-Research-Source': 'GITHUB_ACTIONS',
    },
    body: rawBody,
  });

  const text = await res.text();
  if (!res.ok) {
    console.error(JSON.stringify({ ok: false, status: res.status, response: text.slice(0, 500) }));
    process.exit(1);
  }

  console.log(JSON.stringify({ ok: true, status: res.status, targetUrl, response: text.slice(0, 500) }));
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  process.exit(1);
});
