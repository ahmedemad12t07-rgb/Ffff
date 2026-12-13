export type NavPageId =
  | 'dashboard'
  | 'trading-sessions'
  | 'ceo'
  | 'mgr1'
  | 'emp001'
  | 'emp002'
  | 'emp003'
  | 'emp004'
  | 'emp005'
  | 'emp006'
  | 'emp007'
  | 'emp008'
  | 'emp009'
  | 'emp011'
  | 'emp012'
  | 'emp013'
  | 'emp014'
  | 'emp015'
  | 'mgr2'
  | 'mgr3'
  | 'mgr4'
  | 'agents'
  | 'market'
  | 'strategies'
  | 'risk'
  | 'quant'
  | 'tasks'
  | 'memory'
  | 'audit'
  | 'reports'
  | 'settings'
  | 'connectivity'
  | 'alerts';

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  role_id: string;
  status: string;
  firebase_uid?: string | null;
}

export interface WorkspaceState {
  user_id: string;
  last_page: string;
  active_filters: Record<string, unknown>;
  draft_state: Record<string, unknown>;
  preferences: Record<string, unknown>;
  last_transaction_id: string | null;
  updated_at: string;
}

export interface AuthSessionResponse {
  token: string;
  expiresAt: string;
  sessionId: string;
  user: AuthUser;
  permissions: string[];
  workspaceState?: WorkspaceState;
}

export interface InstitutionTransaction {
  id: string;
  user_id: string;
  user_email: string;
  user_role: string;
  tx_type: string;
  symbol: string;
  title: string;
  summary: string;
  payload: Record<string, unknown>;
  status: string;
  page_context: string;
  created_at: string;
  updated_at: string;
}

export interface TradingSessionOperation {
  id: string;
  session_id: string;
  user_id: string;
  side: 'BUY' | 'SELL' | 'ADJUSTMENT';
  symbol: string;
  volume: number;
  entry_price: number;
  exit_price: number | null;
  pnl: number;
  balance_after: number;
  notes: string | null;
  status: string;
  created_at: string;
}

export interface TradingSessionReport {
  id: string;
  session_id: string;
  user_id: string;
  opening_balance: number;
  closing_balance: number;
  total_pnl: number;
  total_operations: number;
  buy_count: number;
  sell_count: number;
  report_hash: string;
  created_at: string;
  summary: {
    sessionId?: string;
    accountRef?: string;
    symbol?: string;
    mode?: string;
    openedAt?: string;
    closedAt?: string;
    closedByUserId?: string;
    closedByEmail?: string;
    openingBalance?: number;
    closingBalance?: number;
    totalPnl?: number;
    returnPct?: number;
    totalOperations?: number;
    buyCount?: number;
    sellCount?: number;
    adjustmentCount?: number;
    winningOps?: number;
    losingOps?: number;
    closingNotes?: string | null;
    operationsSnapshot?: Array<Record<string, unknown>>;
  };
}

export interface TradingSessionRecord {
  id: string;
  user_id: string;
  user_email: string;
  account_ref: string;
  symbol: string;
  mode: 'SIMULATION' | 'PAPER_ANALYSIS';
  opening_balance: number;
  current_balance: number;
  closing_balance: number | null;
  realized_pnl: number;
  operations_count: number;
  status: 'OPEN' | 'CLOSED';
  opened_at: string;
  closed_at: string | null;
  notes: string | null;
  closing_report_id: string | null;
  updated_at: string;
  operations?: TradingSessionOperation[];
  closingReport?: TradingSessionReport | null;
}

export interface PersistenceStatusResponse {
  sqlite: {
    active: boolean;
    dbPath: string;
    nonDestructiveStartup: boolean;
  };
  postgresql: {
    configured: boolean;
    connected: boolean;
    mode: string;
    error: string | null;
  };
  firestoreCloudSync: {
    enabled: boolean;
    projectId: string;
    mode: string;
  };
  counts: {
    users: number;
    activeAuthSessions: number;
    transactions: number;
    openTradingSessions: number;
    archivedTradingSessions: number;
  };
}

export interface AgentRecord {
  id: string;
  code: string;
  name_ar: string;
  name_en: string;
  role_title: string;
  tier: 'EXECUTIVE' | 'DIRECTOR' | 'SPECIALIST';
  supervisor_id: string | null;
  status: string;
  last_task: string | null;
  last_report: string | null;
  task_count: number;
  error_rate: number | null;
  responsibilities_json: string;
  permissions_json: string;
  independence_level?: string;
  last_updated: string;
}

export interface CandleBar {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  spread: number | null;
  data_source: string;
  is_demo: number;
}

export interface TimeframeAnalysis {
  timeframe: string;
  available: boolean;
  isDemo: boolean;
  dataSource: string;
  bias: string;
  structure: string;
  volatility: string;
  liquidityStatus: string;
  atr14: number | null;
  rsi14: number | null;
  sma20: number | null;
  sma50: number | null;
  supportLevels: number[];
  resistanceLevels: number[];
  supplyZones: Array<{ top: number; bottom: number }>;
  demandZones: Array<{ top: number; bottom: number }>;
  bosMarkers: Array<{ ts: number; price: number; type: 'BOS' | 'CHOCH'; direction: 'BULL' | 'BEAR' }>;
  lastPrice?: number;
  lastTs?: number;
}

export interface TwelveDataLiveQuote {
  symbol: string;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  last: number;
  open: number | null;
  high: number | null;
  low: number | null;
  previousClose: number | null;
  change: number | null;
  changePct: number | null;
  timestamp: string;
  latencyMs: number;
  dataSource: string;
  keySource: string;
  cached?: boolean;
}

export interface DemoAccountRecord {
  id: string;
  label: string;
  account_type: string;
  broker_name: string | null;
  currency: string;
  balance: number;
  equity: number;
  used_margin: number;
  available_margin: number;
  margin_level: number | null;
  daily_pnl: number;
  current_drawdown: number;
  max_drawdown: number;
  connection_status: string;
  is_demo: number;
  updated_at: string;
}

export interface DemoPositionRecord {
  id: string;
  account_id: string;
  user_id: string | null;
  symbol: string;
  direction: 'BUY' | 'SELL';
  lots: number;
  open_price: number;
  close_price: number | null;
  stop_loss: number | null;
  take_profit: number | null;
  unrealized_pnl: number | null;
  realized_pnl: number | null;
  commission: number | null;
  spread: number | null;
  margin_used: number | null;
  price_source: string | null;
  trading_session_id: string | null;
  notes: string | null;
  status: string;
  opened_at: string;
  closed_at: string | null;
}

export interface DemoOrderRecord {
  id: string;
  account_id: string;
  symbol: string;
  order_type: string;
  direction: string;
  lots: number;
  requested_price: number | null;
  filled_price: number | null;
  stop_loss: number | null;
  take_profit: number | null;
  price_source: string | null;
  status: string;
  created_by: string;
  created_at: string;
}

export interface DemoTradingStateResponse {
  quote: TwelveDataLiveQuote | null;
  quoteError: string | null;
  offlineBuildMode: boolean;
  account: DemoAccountRecord;
  riskProfile: {
    halted: number;
    halt_reason: string | null;
    max_open_lots: number;
    max_risk_per_trade_pct: number;
    broker_contract_size: number | null;
    broker_leverage: number | null;
    broker_min_lot: number | null;
    broker_max_lot: number | null;
  };
  openPositions: DemoPositionRecord[];
  closedPositions: DemoPositionRecord[];
  recentOrders: DemoOrderRecord[];
  autoClosedIds: string[];
  autoClosedTrades?: Array<{
    id: string;
    direction: 'BUY' | 'SELL';
    lots: number;
    openPrice: number;
    closePrice: number;
    closeStatus: 'CLOSED_SL' | 'CLOSED_TP';
    realizedPnl: number;
    stopLoss: number | null;
    takeProfit: number | null;
  }>;
}
