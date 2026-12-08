export type NavPageId =
  | 'dashboard'
  | 'ceo'
  | 'mgr1'
  | 'emp001'
  | 'emp002'
  | 'emp003'
  | 'emp004'
  | 'emp005'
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
