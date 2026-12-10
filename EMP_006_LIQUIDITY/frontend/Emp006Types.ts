import type {
  Emp006AlgorithmParams,
  Emp006BacktestResult,
  Emp006BehaviorMetrics,
  Emp006Candle,
  Emp006DatasetRecord,
  Emp006FailureRecord,
  Emp006LiquidityEvent,
  Emp006LiquidityLevel,
  Emp006MicrostructureReport,
  Emp006ModelVersionRecord,
  Emp006MtfAlignmentReport,
  Emp006ReplayFrame,
  Emp006ReportRecord,
  Emp006Role,
  Emp006TestCaseResult,
  Emp006Timeframe,
  Emp006ValidationRun,
} from '../backend_ts/types';

export type Emp006ScreenId =
  | 'S01_OVERVIEW'
  | 'S02_INGESTION'
  | 'S03_DATA_QUALITY'
  | 'S04_LIQUIDITY_MAP'
  | 'S05_BSL_SSL'
  | 'S06_EQH_EQL'
  | 'S07_SWINGS_CAUSAL'
  | 'S08_SESSIONS_RANGE'
  | 'S09_CLUSTERS'
  | 'S10_EVENTS_EXPLORER'
  | 'S11_SWEEP_DEPTH'
  | 'S12_BREAKOUT_AMBIGUITY'
  | 'S13_DISPLACEMENT'
  | 'S14_MFE_MAE'
  | 'S15_HYPOTHESES'
  | 'S16_MTF_ALIGNMENT'
  | 'S17_MTF_CONFLICTS'
  | 'S18_SPREAD_MICRO'
  | 'S19_COMEX_ORDERBOOK'
  | 'S20_BASELINES'
  | 'S21_CALIBRATION_CI'
  | 'S22_SPLITS_DRIFT'
  | 'S23_REPLAY_DEBUGGER'
  | 'S24_RESEARCH_BACKTEST'
  | 'S25_REPORTS_CONTRACTS'
  | 'S26_GOVERNANCE_TESTS';

export const EMP006_SCREENS: Array<{ id: Emp006ScreenId; code: string; title: string; group: string }> = [
  { id: 'S01_OVERVIEW', code: 'S01', title: 'Command Overview', group: 'Core & Data' },
  { id: 'S02_INGESTION', code: 'S02', title: 'CSV & Data Ingestion', group: 'Core & Data' },
  { id: 'S03_DATA_QUALITY', code: 'S03', title: 'Quality & NY DST', group: 'Core & Data' },
  { id: 'S04_LIQUIDITY_MAP', code: 'S04', title: 'Interactive Liquidity Map', group: 'Liquidity Pools' },
  { id: 'S05_BSL_SSL', code: 'S05', title: 'BSL & SSL Explorer', group: 'Liquidity Pools' },
  { id: 'S06_EQH_EQL', code: 'S06', title: 'EQH / EQL Cluster Lab', group: 'Liquidity Pools' },
  { id: 'S07_SWINGS_CAUSAL', code: 'S07', title: 'Causal Swings Timing', group: 'Liquidity Pools' },
  { id: 'S08_SESSIONS_RANGE', code: 'S08', title: 'PDH/PWH & Sessions', group: 'Liquidity Pools' },
  { id: 'S09_CLUSTERS', code: 'S09', title: 'Origin Cluster Zones', group: 'Liquidity Pools' },
  { id: 'S10_EVENTS_EXPLORER', code: 'S10', title: 'Events & 6-State Machine', group: 'Events & Behavior' },
  { id: 'S11_SWEEP_DEPTH', code: 'S11', title: 'Sweep Depth / ATR', group: 'Events & Behavior' },
  { id: 'S12_BREAKOUT_AMBIGUITY', code: 'S12', title: 'Breakout vs Ambiguity', group: 'Events & Behavior' },
  { id: 'S13_DISPLACEMENT', code: 'S13', title: 'Displacement & FVG', group: 'Events & Behavior' },
  { id: 'S14_MFE_MAE', code: 'S14', title: 'MFE / MAE & Follow-Through', group: 'Events & Behavior' },
  { id: 'S15_HYPOTHESES', code: 'S15', title: 'Research Hypotheses', group: 'Events & Behavior' },
  { id: 'S16_MTF_ALIGNMENT', code: 'S16', title: 'H4/H1/M15 Alignment', group: 'MTF & Micro' },
  { id: 'S17_MTF_CONFLICTS', code: 'S17', title: 'Deduplication & Conflicts', group: 'MTF & Micro' },
  { id: 'S18_SPREAD_MICRO', code: 'S18', title: 'Spread & Quote Sync', group: 'MTF & Micro' },
  { id: 'S19_COMEX_ORDERBOOK', code: 'S19', title: 'COMEX vs Spot & Book', group: 'MTF & Micro' },
  { id: 'S20_BASELINES', code: 'S20', title: '4 Statistical Baselines', group: 'Quant Validation' },
  { id: 'S21_CALIBRATION_CI', code: 'S21', title: 'Calibration & Bootstrap CI', group: 'Quant Validation' },
  { id: 'S22_SPLITS_DRIFT', code: 'S22', title: 'OOS Splits, Drift & Lookahead', group: 'Quant Validation' },
  { id: 'S23_REPLAY_DEBUGGER', code: 'S23', title: 'Online vs Retro Replay', group: 'Replay & Research' },
  { id: 'S24_RESEARCH_BACKTEST', code: 'S24', title: 'Research Backtester', group: 'Replay & Research' },
  { id: 'S25_REPORTS_CONTRACTS', code: 'S25', title: '15-Sec Reports & Contracts', group: 'Governance' },
  { id: 'S26_GOVERNANCE_TESTS', code: 'S26', title: 'Versions, Audit & 58 Tests', group: 'Governance' },
];

export interface Emp006OverviewPayload {
  identity: {
    employeeId: string;
    officialName: string;
    roleTitle: string;
    institution: string;
    directManager: string;
    instrument: 'XAUUSD';
    timeframes: Record<Emp006Timeframe, string>;
    realTradingProhibited: boolean;
  };
  actorEmp006Role: Emp006Role;
  activeParams: Emp006AlgorithmParams;
  counts: {
    datasets: number;
    versions: number;
    reports: number;
    validations: number;
    backtests: number;
    contracts: number;
  };
  datasets: Array<Omit<Emp006DatasetRecord, 'candles'>>;
  versions: Emp006ModelVersionRecord[];
  liveAdapter: { offlineBuildMode: boolean; connected: boolean; provider: string; status: string; message: string };
  pythonWorker: { configured: boolean; offlineBlocked: boolean; targetUrl: string | null; status: string };
  auditChain: { valid: boolean; totalRecords: number; brokenAtAuditId: string | null };
}

export interface Emp006AnalysisPayload {
  datasetId: string;
  timeframe: Emp006Timeframe;
  isSyntheticDemo: boolean;
  modelVersion: string;
  candles: Emp006Candle[];
  levels: Emp006LiquidityLevel[];
  events: Emp006LiquidityEvent[];
  behaviors: Emp006BehaviorMetrics[];
  microstructure: Emp006MicrostructureReport;
  mtf?: Emp006MtfAlignmentReport;
}

export interface Emp006TestSuiteSummary {
  total: number;
  passed: number;
  failed: number;
  blocked: number;
  executedAt: string;
  testVersion: string;
  results: Emp006TestCaseResult[];
}

export type {
  Emp006BacktestResult,
  Emp006BehaviorMetrics,
  Emp006Candle,
  Emp006DatasetRecord,
  Emp006FailureRecord,
  Emp006LiquidityEvent,
  Emp006LiquidityLevel,
  Emp006MicrostructureReport,
  Emp006ModelVersionRecord,
  Emp006MtfAlignmentReport,
  Emp006ReplayFrame,
  Emp006ReportRecord,
  Emp006Timeframe,
  Emp006ValidationRun,
};
