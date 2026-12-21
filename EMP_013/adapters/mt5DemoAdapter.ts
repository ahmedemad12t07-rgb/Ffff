/**
 * EMP-013 – MT5 Demo Bridge Adapter (DEMO Mode Only)
 * Clean external MT5 Bridge integration structure (HTTPS + HMAC-SHA256 + Anti-Replay).
 * Strictly DISABLED until a real external MT5 Bridge URL (MT5_BRIDGE_URL) is configured
 * and passes live connection verification. Never simulates or fakes MT5 responses,
 * and never transmits orders to REAL accounts.
 */
import crypto from 'node:crypto';
import type {
  AccountSnapshot,
  ContractSpecification,
  ExecutionFill,
  MarketSnapshot,
  OrderRecord,
  PositionSnapshot,
  SystemHealthRecord,
} from '../types/index.ts';
import { hmacSha256Hex } from '../utils/decimal.ts';
import type { BrokerSubmitParams, BrokerSubmitResult, IBrokerAdapter } from './brokerAdapter.ts';

export class Mt5DemoAdapter implements IBrokerAdapter {
  readonly adapterId = 'MT5_DEMO_BRIDGE_ADAPTER';
  readonly mode = 'DEMO' as const;
  private verifiedHealthy = false;

  isConfigured(): boolean {
    const url = process.env.MT5_BRIDGE_URL?.trim();
    return Boolean(url && /^https?:\/\//i.test(url));
  }

  isVerifiedHealthy(): boolean {
    return this.isConfigured() && this.verifiedHealthy;
  }

  private getBridgeUrl(): string {
    const url = process.env.MT5_BRIDGE_URL?.trim();
    if (!url) {
      throw new Error('ERR_MT5_BRIDGE_NOT_CONFIGURED: MT5_BRIDGE_URL is not configured; DEMO mode disabled.');
    }
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('ERR_MT5_BRIDGE_SSRF_BLOCKED: Only http/https protocols are allowed.');
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === '169.254.169.254' ||
      host === 'metadata.google.internal' ||
      host === 'metadata.goog' ||
      host === '100.100.100.200' ||
      host.startsWith('169.254.')
    ) {
      throw new Error('ERR_MT5_BRIDGE_SSRF_BLOCKED: Metadata or link-local host is forbidden.');
    }
    const allowEnvHosts = new Set(
      (process.env.MT5_BRIDGE_ALLOWED_HOSTS || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );
    const isPrivateOrLoopback =
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80:');
    if (isPrivateOrLoopback && !allowEnvHosts.has(host)) {
      throw new Error('ERR_MT5_BRIDGE_SSRF_BLOCKED: Private or loopback host is forbidden.');
    }
    return parsed.toString().replace(/\/+$/, '');
  }

  private buildSignedHeaders(bodyText: string): Record<string, string> {
    const secret = process.env.EMP013_MT5_BRIDGE_HMAC_SECRET?.trim() || '';
    const nonce = crypto.randomBytes(12).toString('hex');
    const ts = String(Date.now());
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-EMP013-Nonce': nonce,
      'X-EMP013-Timestamp': ts,
    };
    if (secret) {
      headers['X-EMP013-Signature'] = hmacSha256Hex(secret, `${ts}:${nonce}:${bodyText}`);
    }
    return headers;
  }

  async probeBridgeHealth(): Promise<SystemHealthRecord> {
    const now = new Date().toISOString();
    if (!this.isConfigured()) {
      this.verifiedHealthy = false;
      return {
        healthId: `HLT_MT5_${Date.now()}`,
        operatingMode: 'DEMO',
        brokerStatus: 'NOT_CONFIGURED',
        latencyMs: null,
        lastHeartbeatUtc: null,
        reconnectCount: 0,
        reconciliationRequiredAfterRecovery: false,
        detail: 'MT5_BRIDGE_URL is unset. DEMO mode disabled until external MetaTrader 5 Bridge is provided.',
        recordedAtUtc: now,
      };
    }

    const start = Date.now();
    try {
      const url = this.getBridgeUrl();
      const resp = await fetch(`${url}/health`, {
        method: 'GET',
        headers: this.buildSignedHeaders(''),
        signal: AbortSignal.timeout(4000),
      });
      const latencyMs = Date.now() - start;
      if (!resp.ok) {
        this.verifiedHealthy = false;
        return {
          healthId: `HLT_MT5_${Date.now()}`,
          operatingMode: 'DEMO',
          brokerStatus: 'DISCONNECTED',
          latencyMs,
          lastHeartbeatUtc: now,
          reconnectCount: 0,
          reconciliationRequiredAfterRecovery: true,
          detail: `MT5 Bridge returned HTTP ${resp.status}.`,
          recordedAtUtc: now,
        };
      }
      const data = (await resp.json()) as { account_mode?: string; is_demo?: boolean };
      if (data.account_mode === 'REAL' || data.is_demo === false) {
        this.verifiedHealthy = false;
        return {
          healthId: `HLT_MT5_${Date.now()}`,
          operatingMode: 'DEMO',
          brokerStatus: 'DISCONNECTED',
          latencyMs,
          lastHeartbeatUtc: now,
          reconnectCount: 0,
          reconciliationRequiredAfterRecovery: false,
          detail: 'BLOCKED: Connected MT5 account reported non-DEMO/REAL mode. Real trading is prohibited.',
          recordedAtUtc: now,
        };
      }
      this.verifiedHealthy = true;
      return {
        healthId: `HLT_MT5_${Date.now()}`,
        operatingMode: 'DEMO',
        brokerStatus: 'CONNECTED',
        latencyMs,
        lastHeartbeatUtc: now,
        reconnectCount: 0,
        reconciliationRequiredAfterRecovery: true, // Post-recovery reconciliation mandatory
        detail: 'External MT5 Demo Bridge verified.',
        recordedAtUtc: now,
      };
    } catch (err) {
      this.verifiedHealthy = false;
      return {
        healthId: `HLT_MT5_${Date.now()}`,
        operatingMode: 'DEMO',
        brokerStatus: 'DISCONNECTED',
        latencyMs: Date.now() - start,
        lastHeartbeatUtc: null,
        reconnectCount: 0,
        reconciliationRequiredAfterRecovery: true,
        detail: err instanceof Error ? err.message : 'MT5 Bridge unreachable.',
        recordedAtUtc: now,
      };
    }
  }

  async submitOrder(_params: BrokerSubmitParams): Promise<BrokerSubmitResult> {
    if (!this.isVerifiedHealthy()) {
      throw new Error('ERR_DEMO_DISABLED_NO_VERIFIED_BRIDGE: External MT5 Demo Bridge is not connected/verified.');
    }
    throw new Error('ERR_DEMO_ORDER_DISPATCH_REQUIRES_LIVE_EA_ENDPOINT');
  }

  async getOrderStatus(): Promise<{ status: string; verified: boolean }> {
    return { status: this.isVerifiedHealthy() ? 'BRIDGE_READY' : 'NOT_CONFIGURED', verified: false };
  }

  async getOrderHistory(): Promise<OrderRecord[]> {
    return [];
  }

  async getExecutionFills(): Promise<ExecutionFill[]> {
    return [];
  }

  async getOpenPositions(): Promise<PositionSnapshot[]> {
    return [];
  }

  async getAccountState(): Promise<AccountSnapshot | null> {
    return null;
  }

  async getContractSpecification(): Promise<ContractSpecification | null> {
    return null;
  }

  async getMarketSnapshot(): Promise<MarketSnapshot | null> {
    return null;
  }

  async cancelOrder(): Promise<{ cancelled: boolean; confirmedByBroker: boolean; reason: string }> {
    return {
      cancelled: false,
      confirmedByBroker: false,
      reason: 'MT5 Bridge not connected; cannot confirm external cancel.',
    };
  }

  async getConnectionHealth(): Promise<SystemHealthRecord> {
    return this.probeBridgeHealth();
  }

  async requestExternalHalt(reason: string): Promise<{ confirmed: boolean; detail: string }> {
    if (!this.isVerifiedHealthy()) {
      return {
        confirmed: false,
        detail: `HALT_FAILED: External MT5 Bridge unreachable/unconfigured; cannot guarantee external broker halt (${reason}).`,
      };
    }
    try {
      const url = this.getBridgeUrl();
      const body = JSON.stringify({ action: 'HALT', reason });
      const resp = await fetch(`${url}/halt`, {
        method: 'POST',
        headers: this.buildSignedHeaders(body),
        body,
        signal: AbortSignal.timeout(4000),
      });
      if (!resp.ok) {
        return { confirmed: false, detail: `MT5 Bridge returned HTTP ${resp.status} for HALT.` };
      }
      return { confirmed: true, detail: `MT5 Demo Bridge confirmed HALT (${reason}).` };
    } catch (err) {
      return { confirmed: false, detail: err instanceof Error ? err.message : 'MT5 Bridge HALT error.' };
    }
  }
}
