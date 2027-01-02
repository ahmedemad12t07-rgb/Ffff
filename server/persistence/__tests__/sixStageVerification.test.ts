import crypto from 'crypto';
import { describe, expect, it } from 'vitest';
import {
  EXTERNAL_IMPORT_MAX_CLOCK_SKEW_MS,
  signExternalResearchImportPayload,
  verifyExternalResearchImportSignature,
} from '../../engines/externalResearchComputeContract.ts';
import { runFullConnectivityProbe } from '../../engines/connectivityProbeEngine.ts';
import { computeProvisionalSlTp } from '../../engines/preExecutionGate.ts';
import { assertProductionSessionSecret } from '../../auth.ts';

describe('Six-Stage Verification Suite (Stages 1, 2, 3, 5)', () => {
  describe('Stage 1: Signed external research import HMAC verification', () => {
    const secret = 'test-hmac-secret-at-least-32-chars-long-9876543210';
    const rawBody = JSON.stringify({ hello: 'world', mode: 'EXTERNAL_EVIDENCE_ONLY_NO_APPROVAL' });

    it('accepts valid signed payload and rejects tampered body, wrong secret, stale timestamp, and bad nonce', () => {
      const nowMs = Date.now();
      const timestamp = String(nowMs);
      const nonce = `gha-${crypto.randomBytes(8).toString('hex')}`;
      const signature = signExternalResearchImportPayload({ rawBody, timestamp, nonce, secret });

      expect(
        verifyExternalResearchImportSignature({ rawBody, timestamp, nonce, signature, secret, nowMs }).ok
      ).toBe(true);

      // Tampered body
      expect(
        verifyExternalResearchImportSignature({
          rawBody: rawBody + ' ',
          timestamp,
          nonce,
          signature,
          secret,
          nowMs,
        }).error
      ).toBe('SIGNATURE_MISMATCH');

      // Wrong secret
      expect(
        verifyExternalResearchImportSignature({
          rawBody,
          timestamp,
          nonce,
          signature,
          secret: 'wrong-secret-that-is-still-32-characters-long-000',
          nowMs,
        }).error
      ).toBe('SIGNATURE_MISMATCH');

      // Stale timestamp
      const staleTs = String(nowMs - EXTERNAL_IMPORT_MAX_CLOCK_SKEW_MS - 10_000);
      const staleSig = signExternalResearchImportPayload({ rawBody, timestamp: staleTs, nonce, secret });
      expect(
        verifyExternalResearchImportSignature({
          rawBody,
          timestamp: staleTs,
          nonce,
          signature: staleSig,
          secret,
          nowMs,
        }).error
      ).toBe('TIMESTAMP_OUT_OF_WINDOW');

      // Missing/short secret
      expect(
        verifyExternalResearchImportSignature({
          rawBody,
          timestamp,
          nonce,
          signature,
          secret: 'short',
          nowMs,
        }).error
      ).toBe('IMPORT_SECRET_NOT_CONFIGURED');

      // Invalid nonce
      expect(
        verifyExternalResearchImportSignature({
          rawBody,
          timestamp,
          nonce: 'bad nonce with spaces',
          signature,
          secret,
          nowMs,
        }).error
      ).toBe('INVALID_NONCE');
    });
  });

  describe('Stage 2: Honest economic_calendar_api connectivity probe', () => {
    it('does not falsely report economic_calendar_api as CONNECTED/HEALTHY when a keyed provider lacks EMP008_NEWS_API_KEY', async () => {
      const prevUrl = process.env.EMP008_NEWS_API_URL;
      const prevKey = process.env.EMP008_NEWS_API_KEY;
      process.env.EMP008_NEWS_API_URL = 'https://api.financialmodelingprep.com/api/v3/economic_calendar';
      delete process.env.EMP008_NEWS_API_KEY;
      try {
        const res = (await runFullConnectivityProbe('TEST_ACTOR', 'SUPER_ADMIN')) as Array<{
          service_key: string;
          connection_status: string;
          health_status: string;
        }>;
        const econ = res.find((r) => r.service_key === 'economic_calendar_api');
        expect(econ).toBeDefined();
        expect(econ!.connection_status).not.toBe('CONNECTED');
        expect(econ!.health_status).not.toBe('HEALTHY');
        expect(['NOT_CONFIGURED', 'OFFLINE', 'ERROR']).toContain(econ!.connection_status);
      } finally {
        if (prevUrl !== undefined) process.env.EMP008_NEWS_API_URL = prevUrl;
        else delete process.env.EMP008_NEWS_API_URL;
        if (prevKey !== undefined) process.env.EMP008_NEWS_API_KEY = prevKey;
        else delete process.env.EMP008_NEWS_API_KEY;
      }
    }, 25_000);
  });

  describe('Stage 3: No hardcoded calculation defaults in computeProvisionalSlTp', () => {
    it('throws REQUEST_MORE_DATA when any required input (atr14, lots, contractSize, equity, maxRiskPerTradePct) is missing', () => {
      const base = {
        direction: 'BUY' as const,
        entryPrice: 2650,
        lots: 0.05,
        contractSize: 100,
        equity: 10000,
        maxRiskPerTradePct: 1.0,
        spread: 0.3,
        atr14: 4.5,
      };
      expect(() => computeProvisionalSlTp({ ...base, atr14: null })).toThrow(/REQUEST_MORE_DATA/);
      expect(() => computeProvisionalSlTp({ ...base, lots: null })).toThrow(/REQUEST_MORE_DATA/);
      expect(() => computeProvisionalSlTp({ ...base, contractSize: null })).toThrow(/REQUEST_MORE_DATA/);
      expect(() => computeProvisionalSlTp({ ...base, equity: null })).toThrow(/REQUEST_MORE_DATA/);
      expect(() => computeProvisionalSlTp({ ...base, maxRiskPerTradePct: null })).toThrow(/REQUEST_MORE_DATA/);

      const ok = computeProvisionalSlTp(base);
      expect(ok.stopLoss).toBeLessThan(base.entryPrice);
      expect(ok.takeProfit).toBeGreaterThan(base.entryPrice);
    });
  });

  describe('Stage 5: SESSION_SECRET enforcement in production', () => {
    it('rejects missing or short SESSION_SECRET in production and accepts >=32 chars', () => {
      expect(() =>
        assertProductionSessionSecret({ NODE_ENV: 'production', VITEST: 'false', OFFLINE_BUILD_MODE: 'false' })
      ).toThrow(/SESSION_SECRET/);

      expect(() =>
        assertProductionSessionSecret({
          NODE_ENV: 'production',
          VITEST: 'false',
          OFFLINE_BUILD_MODE: 'false',
          SESSION_SECRET: 'too-short',
        })
      ).toThrow(/SESSION_SECRET/);

      const validSecret = 'a'.repeat(40);
      expect(
        assertProductionSessionSecret({
          NODE_ENV: 'production',
          VITEST: 'false',
          OFFLINE_BUILD_MODE: 'false',
          SESSION_SECRET: validSecret,
        })
      ).toBe(validSecret);

      // Dev / test allowed without throwing
      expect(assertProductionSessionSecret({ NODE_ENV: 'development', VITEST: 'false' })).toBeNull();
      expect(assertProductionSessionSecret({ NODE_ENV: 'production', VITEST: 'true' })).toBeNull();
    });
  });
});
