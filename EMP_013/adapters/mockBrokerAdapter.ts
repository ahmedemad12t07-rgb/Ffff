/**
 * EMP-013 – Mock Broker Adapter (SIMULATION Mode Only)
 * Clearly separated from PAPER and MT5 DEMO adapters.
 * Supports deterministic adversarial & recovery scenarios for testing and monitoring simulation.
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

export class MockBrokerAdapter implements IBrokerAdapter {
  readonly adapterId = 'MOCK_SIMULATION_ADAPTER';
  readonly mode = 'SIMULATION' as const;

  private disconnected = false;
  private externalHaltRejectNext = false;
  private orders: OrderRecord[] = [];
  private fills: ExecutionFill[] = [];
  private positions: PositionSnapshot[] = [];
  private balance = 10000;

  setDisconnected(flag: boolean): void {
    this.disconnected = flag;
  }

  setExternalHaltFailMode(flag: boolean): void {
    this.externalHaltRejectNext = flag;
  }

  async submitOrder(params: BrokerSubmitParams): Promise<BrokerSubmitResult> {
    const { order, spec, scenario = 'NORMAL_FILL' } = params;
    const now = new Date().toISOString();
    const brokerOrderId = `SIM_BRK_${order.orderId}`;

    if (this.disconnected || scenario === 'DISCONNECT_UNKNOWN') {
      this.disconnected = true;
      return {
        ack: null,
        fills: [],
        positions: [],
        account: null,
        market: await this.getMarketSnapshot(),
        resultingState: 'UNKNOWN',
        actualSl: null,
        actualTp: null,
        connectionLost: true,
        rejectionReason: 'Connection dropped mid-transmission; state UNKNOWN until reconciliation.',
      };
    }

    if (scenario === 'REJECTED_MARGIN') {
      const ack: BrokerAcknowledgment = {
        ackId: `ACK_${order.orderId}`,
        orderId: order.orderId,
        brokerOrderId,
        accepted: false,
        latencyMs: 38,
        brokerTimestampUtc: now,
        receivedTimestampUtc: now,
        rawStatus: 'REJECTED',
        validSignature: true,
      };
      return {
        ack,
        fills: [],
        positions: [],
        account: await this.getAccountState(),
        market: await this.getMarketSnapshot(),
        resultingState: 'REJECTED',
        actualSl: null,
        actualTp: null,
        rejectionCode: 'ERR_NO_MONEY',
        rejectionReason: 'Simulated broker rejection: insufficient free margin.',
      };
    }

    const ack: BrokerAcknowledgment = {
      ackId: `ACK_${order.orderId}`,
      orderId: order.orderId,
      brokerOrderId,
      accepted: true,
      latencyMs: 42,
      brokerTimestampUtc: now,
      receivedTimestampUtc: now,
      rawStatus: 'ACCEPTED',
      validSignature: true,
    };

    const refEntry = order.side === 'BUY' ? order.referenceAsk : order.referenceBid;
    const slipDelta =
      scenario === 'SLIPPAGE_SPIKE'
        ? order.side === 'BUY'
          ? 1.45
          : -1.45
        : order.side === 'BUY'
          ? 0.08
          : -0.08;
    const execPrice = new Decimal(refEntry).plus(slipDelta).toDecimalPlaces(spec.digits).toNumber();
    const actualSl = scenario === 'MISSING_SL' ? null : order.requestedSl;
    const actualTp = order.requestedTp;

    const createdFills: ExecutionFill[] = [];
    let resultingState: OrderRecord['state'] = 'FILLED';
    let posVol = order.requestedVolume;

    if (scenario === 'PARTIAL_FILL' || scenario === 'CANCEL_AFTER_PARTIAL') {
      const p1 = new Decimal(order.requestedVolume).times(0.6).toDecimalPlaces(2).toNumber();
      createdFills.push({
        executionId: `EX_${order.orderId}_1`,
        orderId: order.orderId,
        brokerOrderId,
        fillVolume: p1,
        fillPrice: execPrice,
        fillTimestampUtc: now,
        brokerReference: `${brokerOrderId}-F1`,
        commission: new Decimal(p1).times(7).toDecimalPlaces(2).toNumber(),
        swap: 0,
        accountCurrency: spec.accountCurrency,
        evidenceReference: `SIM_EV_${order.orderId}_1`,
      });
      posVol = p1;
      resultingState = scenario === 'CANCEL_AFTER_PARTIAL' ? 'CANCELLED' : 'PARTIALLY_FILLED';
    } else if (scenario === 'OUT_OF_ORDER_FILLS') {
      const p1 = new Decimal(order.requestedVolume).div(2).toDecimalPlaces(2).toNumber();
      const p2 = new Decimal(order.requestedVolume).minus(p1).toDecimalPlaces(2).toNumber();
      const tEarlier = new Date(Date.now() - 2500).toISOString();
      const tLater = new Date(Date.now() - 500).toISOString();
      // Intentionally push later timestamp first to test out-of-order reconstruction
      createdFills.push(
        {
          executionId: `EX_${order.orderId}_2`,
          orderId: order.orderId,
          brokerOrderId,
          fillVolume: p2,
          fillPrice: new Decimal(execPrice).plus(0.12).toDecimalPlaces(spec.digits).toNumber(),
          fillTimestampUtc: tLater,
          brokerReference: `${brokerOrderId}-F2`,
          commission: new Decimal(p2).times(7).toDecimalPlaces(2).toNumber(),
          swap: 0,
          accountCurrency: spec.accountCurrency,
          evidenceReference: `SIM_EV_${order.orderId}_2`,
        },
        {
          executionId: `EX_${order.orderId}_1`,
          orderId: order.orderId,
          brokerOrderId,
          fillVolume: p1,
          fillPrice: execPrice,
          fillTimestampUtc: tEarlier,
          brokerReference: `${brokerOrderId}-F1`,
          commission: new Decimal(p1).times(7).toDecimalPlaces(2).toNumber(),
          swap: 0,
          accountCurrency: spec.accountCurrency,
          evidenceReference: `SIM_EV_${order.orderId}_1`,
        }
      );
      resultingState = 'FILLED';
    } else {
      createdFills.push({
        executionId: `EX_${order.orderId}_1`,
        orderId: order.orderId,
        brokerOrderId,
        fillVolume: order.requestedVolume,
        fillPrice: execPrice,
        fillTimestampUtc: now,
        brokerReference: `${brokerOrderId}-F1`,
        commission: new Decimal(order.requestedVolume).times(7).toDecimalPlaces(2).toNumber(),
        swap: 0,
        accountCurrency: spec.accountCurrency,
        evidenceReference: `SIM_EV_${order.orderId}_1`,
      });
    }

    const pos: PositionSnapshot = {
      snapshotId: `POS_${order.orderId}`,
      orderId: order.orderId,
      brokerPositionId: `SIM_POS_${order.orderId}`,
      symbol: 'XAUUSD',
      side: order.side,
      volume: posVol,
      openPrice: execPrice,
      actualSl,
      actualTp,
      floatingPnl: 0,
      accountCurrency: spec.accountCurrency,
      operatingMode: 'SIMULATION',
      capturedAtUtc: now,
    };

    this.orders.push({ ...order, brokerOrderId, state: resultingState });
    this.fills.push(...createdFills);
    this.positions.push(pos);

    return {
      ack,
      fills: createdFills,
      positions: [pos],
      account: await this.getAccountState(spec.accountCurrency),
      market: {
        snapshotId: `MKT_${Date.now()}`,
        symbol: 'XAUUSD',
        bid: order.referenceBid,
        ask: order.referenceAsk,
        spreadPoints: new Decimal(order.referenceAsk).minus(order.referenceBid).div(spec.tickSize).toNumber(),
        source: 'MOCK_SIMULATION_FEED',
        operatingMode: 'SIMULATION',
        quoteTimestampUtc: now,
        stale: false,
      },
      resultingState,
      actualSl,
      actualTp,
    };
  }

  async getOrderStatus(orderId: string): Promise<{ status: string; verified: boolean }> {
    const found = this.orders.find((o) => o.orderId === orderId);
    return { status: found ? found.state : 'NOT_FOUND', verified: true };
  }

  async getOrderHistory(): Promise<OrderRecord[]> {
    return [...this.orders];
  }

  async getExecutionFills(orderId?: string): Promise<ExecutionFill[]> {
    return orderId ? this.fills.filter((f) => f.orderId === orderId) : [...this.fills];
  }

  async getOpenPositions(): Promise<PositionSnapshot[]> {
    return [...this.positions];
  }

  async getAccountState(currency = 'USC'): Promise<AccountSnapshot> {
    return {
      snapshotId: `ACC_SIM_${Date.now()}`,
      operatingMode: 'SIMULATION',
      accountCurrency: currency,
      balance: this.balance,
      equity: this.balance,
      margin: 120,
      freeMargin: new Decimal(this.balance).minus(120).toNumber(),
      floatingPnl: 0,
      consistent: true,
      discrepancyNote: null,
      capturedAtUtc: new Date().toISOString(),
    };
  }

  async getContractSpecification(): Promise<ContractSpecification> {
    return {
      specId: 'SPEC_SIM_XAUUSD_CENT',
      symbol: 'XAUUSD',
      brokerName: 'SUPREME_SIMULATION_BROKER',
      accountType: 'CENT',
      accountCurrency: 'USC',
      contractSize: 1,
      tickSize: 0.01,
      tickValue: 1,
      digits: 2,
      minVolume: 0.01,
      maxVolume: 50,
      volumeStep: 0.01,
      stopLevelPoints: 50,
      freezeLevelPoints: 20,
      profitCalcRules: 'FOREX_CFD_CENT_1OZ',
      marginRequirementInitialPct: 1.0,
      tradingSessions: '00:00-23:00 UTC (Daily break 21:00-22:00 UTC)',
      source: 'MOCK_SIMULATION_REGISTRY',
      isVerified: true,
      validationErrors: [],
      specHash: '0'.repeat(64),
      createdAt: new Date().toISOString(),
    };
  }

  async getMarketSnapshot(): Promise<MarketSnapshot> {
    return {
      snapshotId: `MKT_SIM_${Date.now()}`,
      symbol: 'XAUUSD',
      bid: 2650.0,
      ask: 2650.32,
      spreadPoints: 32,
      source: 'MOCK_SIMULATION_FEED',
      operatingMode: 'SIMULATION',
      quoteTimestampUtc: new Date().toISOString(),
      stale: false,
    };
  }

  async cancelOrder(orderId: string): Promise<{ cancelled: boolean; confirmedByBroker: boolean; reason: string }> {
    return { cancelled: true, confirmedByBroker: true, reason: `Simulated cancel confirmed for ${orderId}` };
  }

  async getConnectionHealth(): Promise<SystemHealthRecord> {
    return {
      healthId: `HLT_SIM_${Date.now()}`,
      operatingMode: 'SIMULATION',
      brokerStatus: this.disconnected ? 'DISCONNECTED' : 'CONNECTED',
      latencyMs: this.disconnected ? null : 24,
      lastHeartbeatUtc: new Date().toISOString(),
      reconnectCount: 0,
      reconciliationRequiredAfterRecovery: this.disconnected,
      detail: this.disconnected ? 'Simulated connection loss active.' : 'Simulation adapter nominal.',
      recordedAtUtc: new Date().toISOString(),
    };
  }

  async requestExternalHalt(reason: string): Promise<{ confirmed: boolean; detail: string }> {
    if (this.externalHaltRejectNext) {
      return { confirmed: false, detail: `Simulated gateway refused/unreachable during HALT (${reason}).` };
    }
    return { confirmed: true, detail: `Simulation gateway confirmed HALT (${reason}).` };
  }
}
