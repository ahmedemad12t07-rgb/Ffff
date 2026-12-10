/**
 * EMP-013 – Unified Broker Adapter Contract
 * Implements all 10 mandatory broker verification methods.
 * Hard-blocks REAL_TRADING at the adapter contract boundary.
 */
import type { OperatingMode } from '../config/constants.ts';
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

export interface BrokerSubmitParams {
  order: OrderRecord;
  spec: ContractSpecification;
  scenario?:
    | 'NORMAL_FILL'
    | 'PARTIAL_FILL'
    | 'OUT_OF_ORDER_FILLS'
    | 'CANCEL_AFTER_PARTIAL'
    | 'DISCONNECT_UNKNOWN'
    | 'MISSING_SL'
    | 'REJECTED_MARGIN'
    | 'SLIPPAGE_SPIKE';
}

export interface BrokerSubmitResult {
  ack: BrokerAcknowledgment | null;
  fills: ExecutionFill[];
  positions: PositionSnapshot[];
  account: AccountSnapshot | null;
  market: MarketSnapshot | null;
  resultingState: OrderRecord['state'];
  actualSl: number | null;
  actualTp: number | null;
  rejectionCode?: string;
  rejectionReason?: string;
  connectionLost?: boolean;
}

export interface IBrokerAdapter {
  readonly adapterId: string;
  readonly mode: OperatingMode;
  submitOrder(params: BrokerSubmitParams): Promise<BrokerSubmitResult>;
  getOrderStatus(orderId: string, brokerOrderId: string | null): Promise<{ status: string; verified: boolean }>;
  getOrderHistory(): Promise<OrderRecord[]>;
  getExecutionFills(orderId?: string): Promise<ExecutionFill[]>;
  getOpenPositions(): Promise<PositionSnapshot[]>;
  getAccountState(): Promise<AccountSnapshot | null>;
  getContractSpecification(symbol: 'XAUUSD'): Promise<ContractSpecification | null>;
  getMarketSnapshot(symbol: 'XAUUSD'): Promise<MarketSnapshot | null>;
  cancelOrder(orderId: string, brokerOrderId: string | null): Promise<{ cancelled: boolean; confirmedByBroker: boolean; reason: string }>;
  getConnectionHealth(): Promise<SystemHealthRecord>;
  requestExternalHalt(reason: string): Promise<{ confirmed: boolean; detail: string }>;
}

export function assertNonRealTradingMode(mode: string): OperatingMode {
  if (String(mode).toUpperCase() === 'REAL_TRADING' || String(mode).toUpperCase() === 'LIVE') {
    throw new Error('ERR_REAL_TRADING_FORBIDDEN: Real trading is strictly disabled across EMP-013.');
  }
  if (mode === 'SIMULATION' || mode === 'PAPER' || mode === 'DEMO') return mode;
  throw new Error(`ERR_INVALID_OPERATING_MODE: Unsupported mode '${mode}'.`);
}
