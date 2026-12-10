/**
 * EMP-013 – HMAC Bridge Signature Verification, Anti-Replay Defense & Input Sanitization
 */
import { timingSafeVerifyHmac } from '../utils/decimal.ts';

export interface ReplayCheckResult {
  valid: boolean;
  reason?: string;
}

export function verifyBridgeSignedMessage(params: {
  nonce: string;
  timestampMs: number;
  signatureHex: string;
  eventType: string;
  payload: Record<string, unknown>;
  seenNonceCheck: (nonce: string) => boolean;
  maxClockSkewMs?: number;
}): ReplayCheckResult {
  const maxSkew = params.maxClockSkewMs ?? 60_000;
  const age = Math.abs(Date.now() - params.timestampMs);
  if (age > maxSkew) {
    return { valid: false, reason: `ERR_REPLAY_EXPIRED_TIMESTAMP: Clock skew ${age}ms exceeds ${maxSkew}ms.` };
  }
  if (params.seenNonceCheck(params.nonce)) {
    return { valid: false, reason: `ERR_REPLAY_NONCE_REUSED: Nonce '${params.nonce}' already consumed.` };
  }

  const secret = process.env.EMP013_MT5_BRIDGE_HMAC_SECRET?.trim();
  if (!secret) {
    return { valid: false, reason: 'ERR_BRIDGE_HMAC_SECRET_UNSET: Cannot verify external bridge message without server secret.' };
  }

  const canonical = `${params.timestampMs}:${params.nonce}:${params.eventType}:${JSON.stringify(params.payload)}`;
  const ok = timingSafeVerifyHmac(secret, canonical, params.signatureHex);
  if (!ok) {
    return { valid: false, reason: 'ERR_INVALID_HMAC_SIGNATURE: Bridge message signature verification failed.' };
  }
  return { valid: true };
}

/**
 * Neutralizes potential prompt/control characters from untrusted external broker text.
 */
export function sanitizeExternalBrokerText(raw: unknown, maxLen = 250): string {
  const s = String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/ignore previous instructions|system prompt|DROP TABLE|<script/gi, '[FILTERED]')
    .trim();
  return s.slice(0, maxLen);
}
