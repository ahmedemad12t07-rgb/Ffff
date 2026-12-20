import { describe, expect, it } from 'vitest';
import { sanitizeDerivWsUrl } from '../../engines/derivEngine.ts';
import { mt5BridgeEngine } from '../../engines/mt5BridgeEngine.ts';
import {
  closeDemoTrade,
  initOrResetDemoAccount,
  openDemoTrade,
} from '../../engines/demoTradingEngine.ts';

describe('Broker URL SSRF & EMP-005 Zero-Trading Guards', () => {
  it('allows official Deriv wss:// endpoints and blocks untrusted hosts or plaintext downgrades', () => {
    expect(sanitizeDerivWsUrl('wss://ws.derivws.com/websockets/v3?app_id=1089')).toBe(
      'wss://ws.derivws.com/websockets/v3?app_id=1089'
    );
    expect(sanitizeDerivWsUrl('https://ws.derivws.com')).toContain('wss://ws.derivws.com/websockets/v3');
    expect(() => sanitizeDerivWsUrl('wss://evil.example.com/ws')).toThrow(/DERIV_WS_HOST_BLOCKED/);
    expect(() => sanitizeDerivWsUrl('ws://ws.derivws.com/websockets/v3')).toThrow(
      /DERIV_WS_INSECURE_PROTOCOL/
    );
    expect(() => sanitizeDerivWsUrl('http://169.254.169.254/latest/meta-data')).toThrow(
      /DERIV_WS_HOST_BLOCKED/
    );
  });

  it('blocks cloud metadata and non-HTTP schemes in mt5BridgeEngine.sanitizeUrl', () => {
    expect(mt5BridgeEngine.sanitizeUrl('https://bridge.example.com/')).toBe('https://bridge.example.com');
    expect(() => mt5BridgeEngine.sanitizeUrl('http://169.254.169.254/latest/meta-data')).toThrow(/SSRF_BLOCKED/);
    expect(() => mt5BridgeEngine.sanitizeUrl('http://metadata.google.internal/computeMetadata')).toThrow(
      /SSRF_BLOCKED/
    );
    expect(() => mt5BridgeEngine.sanitizeUrl('ftp://bridge.example.com')).toThrow(/INVALID|SSRF_BLOCKED/);
  });

  it('strictly blocks EMP-005 and read-only roles from demo account mutation or order execution', async () => {
    for (const blockedRole of ['EMP_005', 'EMP-005', 'ROLE-EMP-005', 'VIEWER', 'CONSUMER']) {
      expect(() => initOrResetDemoAccount(10000, 'test-actor', blockedRole)).toThrow();
      await expect(
        openDemoTrade({
          userId: 'test-actor',
          userEmail: 'test@example.com',
          userRole: blockedRole,
          direction: 'BUY',
          lots: 0.01,
        })
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        closeDemoTrade({
          positionId: 'POS-NONEXISTENT',
          userId: 'test-actor',
          userEmail: 'test@example.com',
          userRole: blockedRole,
        })
      ).rejects.toMatchObject({ status: 403 });
    }
  });
});
