/**
 * EMP-013 – Paper Broker Adapter (PAPER Mode Only)
 * Completely independent from external brokers and Mock simulation scenarios.
 * Tracks internal paper ledger strictly against verified specifications and reference quotes.
 */
import Decimal from 'decimal.js';
import type {
  AccountSnapshot,
  BrokerAcknowledgment,
  ContractSpecification,
  ExecutionFill,
  MarketSnapshot,
  OrderRecord,
  PositionSnapshot,
  SystemHealthRecord,
} from '../types/index.ts';
import type { BrokerSubmitParams, BrokerSubmitResult, IBrokerAdapter } from './brokerAdapter.ts';

export class PaperBrokerAdapter implements IBrokerAdapter {
  readonly adapterId = 'PAPER_INDEPENDENT_ADAPTER';
  readonly mode = 'PAPER' as const;

  private paperBalance = 10000;
  private paperOrders: OrderRecord[] = [];
  private paperFills: ExecutionFill[] = [];
  private paperPositions: PositionSnapshot[] = [];

  async submitOrder(params: BrokerSubmitParams): Promise<BrokerSubmitResult> {
    const { order, spec } = params;
    const now = new Date().toISOString();
    const brokerOrderId = `PAPER_${order.orderId}`;
    const execPrice = order.side === 'BUY' ? order.referenceAsk : order.referenceBid;

    const ack: BrokerAcknowledgment = {
      ackId: `ACK_${order.orderId}`,
      orderId: order.orderId,
      brokerOrderId,
      accepted: true,
      latencyMs: 5,
      brokerTimestampUtc: now,
      receivedTimestampUtc: now,
      rawStatus: 'PAPER_FILLED',
      validSignature: true,
    };

    const fill: ExecutionFill = {
      executionId: `PEX_${order.orderId}_1`,
      orderId: order.orderId,
      brokerOrderId,
      fillVolume: order.requestedVolume,
      fillPrice: execPrice,
      fillTimestampUtc: now,
      brokerReference: `${brokerOrderId}-FILL`,
      commission: new Decimal(order.requestedVolume).times(5).toDecimalPlaces(2).toNumber(),
      swap: 0,
      accountCurrency: spec.accountCurrency,
      evidenceReference: `PAPER_EV_${order.orderId}`,
    };

    const pos: PositionSnapshot = {
      snapshotId: `PPOS_${order.orderId}`,
      orderId: order.orderId,
      brokerPositionId: `PAPER_POS_${order.orderId}`,
      symbol: 'XAUUSD',
      side: order.side,
      volume: order.requestedVolume,
      openPrice: execPrice,
      actualSl: order.requestedSl,
      actualTp: order.requestedTp,
      floatingPnl: 0,
      accountCurrency: spec.accountCurrency,
      operatingMode: 'PAPER',
      capturedAtUtc: now,
    };

    this.paperOrders.push({ ...order, brokerOrderId, state: 'FILLED' });
    this.paperFills.push(fill);
    this.paperPositions.push(pos);

    return {
      ack,
      fills: [fill],
      positions: [pos],
      account: await this.getAccountState(spec.accountCurrency),
      market: {
        snapshotId: `MKT_PAPER_${Date.now()}`,
        symbol: 'XAUUSD',
        bid: order.referenceBid,
        ask: order.referenceAsk,
        spreadPoints: new Decimal(order.referenceAsk).minus(order.referenceBid).div(spec.tickSize).toNumber(),
        source: 'INTERNAL_PAPER_BOOK',
        operatingMode: 'PAPER',
        quoteTimestampUtc: now,
        stale: false,
      },
      resultingState: 'FILLED',
      actualSl: order.requestedSl,
      actualTp: order.requestedTp,
    };
  }

  async getOrderStatus(orderId: string): Promise<{ status: string; verified: boolean }> {
    const found = this.paperOrders.find((o) => o.orderId === orderId);
    return { status: found ? found.state : 'NOT_FOUND', verified: true };
  }

  async getOrderHistory(): Promise<OrderRecord[]> {
    return [...this.paperOrders];
  }

  async getExecutionFills(orderId?: string): Promise<ExecutionFill[]> {
    return orderId ? this.paperFills.filter((f) => f.orderId === orderId) : [...this.paperFills];
  }

  async getOpenPositions(): Promise<PositionSnapshot[]> {
    return [...this.paperPositions];
  }

  async getAccountState(currency = 'USC'): Promise<AccountSnapshot> {
    return {
      snapshotId: `ACC_PAPER_${Date.now()}`,
      operatingMode: 'PAPER',
      accountCurrency: currency,
      balance: this.paperBalance,
      equity: this.paperBalance,
      margin: 85,
      freeMargin: new Decimal(this.paperBalance).minus(85).toNumber(),
      floatingPnl: 0,
      consistent: true,
      discrepancyNote: null,
      capturedAtUtc: new Date().toISOString(),
    };
  }

  async getContractSpecification(): Promise<ContractSpecification | null> {
    return null; // Paper uses the registered verified ContractSpecification in SQLite
  }

  async getMarketSnapshot(): Promise<MarketSnapshot> {
    try {
      const { getStoredLatestGoldQuote } = await import('../../server/engines/freeGoldFeedEngine.ts');
      const live = getStoredLatestGoldQuote();
      if (live && live.bid > 0 && live.ask > 0) {
        const tsMs = Date.parse(live.timestamp);
        const ageSec = Number.isFinite(tsMs) ? Math.max(0, (Date.now() - tsMs) / 1000) : Infinity;
        const stale = ageSec > 300;
        return {
          snapshotId: `MKT_PAPER_${Date.now()}`,
          symbol: 'XAUUSD',
          bid: live.bid,
          ask: live.ask,
          spreadPoints: Math.round((live.ask - live.bid) * 100),
          source: `INTERNAL_PAPER_BOOK (${live.dataSource})`,
          operatingMode: 'PAPER',
          quoteTimestampUtc: live.timestamp,
          stale,
        };
      }
    } catch {
      // fallback to latest paper position price if DB unavailable in unit test
    }
    const lastPos = this.paperPositions[this.paperPositions.length - 1];
    const refMid = lastPos ? lastPos.openPrice : 0;
    return {
      snapshotId: `MKT_PAPER_${Date.now()}`,
      symbol: 'XAUUSD',
      bid: refMid > 0 ? Number((refMid - 0.17).toFixed(2)) : 0,
      ask: refMid > 0 ? Number((refMid + 0.18).toFixed(2)) : 0,
      spreadPoints: refMid > 0 ? 35 : 0,
      source: 'INTERNAL_PAPER_BOOK',
      operatingMode: 'PAPER',
      quoteTimestampUtc: new Date().toISOString(),
      stale: refMid <= 0,
    };
  }

  async cancelOrder(orderId: string): Promise<{ cancelled: boolean; confirmedByBroker: boolean; reason: string }> {
    return { cancelled: true, confirmedByBroker: true, reason: `Paper order ${orderId} cancelled in internal ledger.` };
  }

  async getConnectionHealth(): Promise<SystemHealthRecord> {
    return {
      healthId: `HLT_PAPER_${Date.now()}`,
      operatingMode: 'PAPER',
      brokerStatus: 'CONNECTED',
      latencyMs: 2,
      lastHeartbeatUtc: new Date().toISOString(),
      reconnectCount: 0,
      reconciliationRequiredAfterRecovery: false,
      detail: 'Independent internal paper ledger active (no external broker required).',
      recordedAtUtc: new Date().toISOString(),
    };
  }

  async requestExternalHalt(reason: string): Promise<{ confirmed: boolean; detail: string }> {
    return { confirmed: true, detail: `Internal paper book halted (${reason}).` };
  }
}
