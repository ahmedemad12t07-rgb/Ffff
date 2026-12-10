/**
 * EMP-012 – SUPREME QUANTITATIVE RISK & PROBABILITY ANALYST (Version 3.0)
 * Core Identity, 30 Official Engines Registry, 16 Approval Gates, 26 UI Pages,
 * and Institutional Prohibition Boundaries.
 */

export const EMP012_IDENTITY = {
  institution: 'SUPREME GOLD AI INSTITUTION',
  employeeId: 'EMP-012',
  officialName: 'SUPREME QUANTITATIVE RISK & PROBABILITY ANALYST',
  directManager: 'MGR-003',
  directManagerTitle: 'Director of Risk & Capital Protection',
  executiveAuthority: 'CEO-001',
  executiveAuthorityTitle: 'SUPREME AI CEO',
  primaryInstrument: 'XAUUSD',
  primaryTimeframe: 'M15',
  supportingTimeframes: ['H1', 'H4'] as const,
  accountType: 'Cent Account',
  operatingStage: 'Historical Backtesting and Demo Trading',
  version: '3.0.0',
} as const;

export const PROHIBITED_ACTIONS = [
  'EXECUTE_TRADES',
  'ISSUE_BUY_SELL_SIGNALS',
  'DETERMINE_EXECUTABLE_LOT_SIZES',
  'REPLACE_EMP011_CAPITAL_MANAGEMENT',
  'DEVELOP_STRATEGIES_FOR_EMP005',
  'MODIFY_INSTITUTIONAL_RISK_LIMITS',
  'SELF_APPROVE_GATES_OR_MODELS',
  'OVERRIDE_MGR003',
  'SUPPRESS_NEGATIVE_STATISTICAL_RESULTS',
  'FABRICATE_MARKET_OR_SIMULATION_DATA',
  'USE_LLM_AS_CALCULATION_ENGINE',
  'SILENTLY_SUBSTITUTE_MISSING_VALUES',
] as const;

export interface EngineRegistryEntry {
  engineId: string;
  code: string;
  name: string;
  category: string;
  formulaSummary: string;
  defaultUnit: string;
  minSampleSize: number;
}

export const OFFICIAL_30_ENGINES: EngineRegistryEntry[] = [
  {
    engineId: 'ENGINE_001',
    code: 'ENG-001',
    name: 'Descriptive Statistical & Performance Metrics Engine',
    category: 'Statistical',
    formulaSummary: 'Mean = (1/n) sum(x_i); Sample Var = sum((x_i - mu)^2)/(n-1); PF = GrossProfit / |GrossLoss|',
    defaultUnit: 'USC / Ratio',
    minSampleSize: 1,
  },
  {
    engineId: 'ENGINE_002',
    code: 'ENG-002',
    name: 'Trade Probability & Conditional Outcome Engine',
    category: 'Probability',
    formulaSummary: 'P(Win)=W/N, P(Loss)=L/N, P(BE)=BE/N; P(A|B)=P(A∩B)/P(B) across regimes/sessions/timeframes',
    defaultUnit: 'Probability [0,1]',
    minSampleSize: 1,
  },
  {
    engineId: 'ENGINE_003',
    code: 'ENG-003',
    name: 'Expectancy, Payoff & R-Multiple Engine',
    category: 'Expectancy',
    formulaSummary: 'E = (P_w * AvgWin) - (P_l * |AvgLoss|); E[R] = mean((PnL_net)/InitialRisk); Net/Gross split',
    defaultUnit: 'USC & R-Multiple',
    minSampleSize: 1,
  },
  {
    engineId: 'ENGINE_004',
    code: 'ENG-004',
    name: 'Return Distribution & Moments Engine',
    category: 'Distribution',
    formulaSummary: 'Sample Skewness G1, Excess Kurtosis G2, Jarque-Bera JB = (n/6)*(S^2 + (K^2)/4), Empirical Quantiles',
    defaultUnit: 'Dimensionless / Return',
    minSampleSize: 4,
  },
  {
    engineId: 'ENGINE_005',
    code: 'ENG-005',
    name: 'Volatility, Downside Deviation & Risk-Adjusted Ratios Engine',
    category: 'Volatility',
    formulaSummary: 'DownsideDev = sqrt(mean(min(0, r - MAR)^2)); Sharpe = (mean-rf)/sd; Sortino = (mean-MAR)/DD',
    defaultUnit: 'Return / Ratio',
    minSampleSize: 2,
  },
  {
    engineId: 'ENGINE_006',
    code: 'ENG-006',
    name: 'Drawdown Depth, Duration & Recovery Engine',
    category: 'Drawdown',
    formulaSummary: 'DD_t = (Peak_t - Equity_t) / Peak_t; UlcerIndex = sqrt(mean(DD%_t^2)); Calmar = AnnRet / MaxDD',
    defaultUnit: '% / Bars / USC',
    minSampleSize: 2,
  },
  {
    engineId: 'ENGINE_007',
    code: 'ENG-007',
    name: 'Consecutive Losing Streak & Streak Probability Engine',
    category: 'Streak Risk',
    formulaSummary: 'Exact DP recurrence for P(max_run >= k in N IID trials) + Markov chain dependence-adjusted simulation',
    defaultUnit: 'Count / Probability',
    minSampleSize: 1,
  },
  {
    engineId: 'ENGINE_008',
    code: 'ENG-008',
    name: 'Consecutive Winning Streak & Streak Probability Engine',
    category: 'Streak Risk',
    formulaSummary: 'Exact DP recurrence for P(win_run >= k in N IID trials) + dependence comparison & recovery impact',
    defaultUnit: 'Count / Probability',
    minSampleSize: 1,
  },
  {
    engineId: 'ENGINE_009',
    code: 'ENG-009',
    name: 'Monte Carlo Simulation Engine',
    category: 'Simulation',
    formulaSummary: 'Seeded Mulberry32: IID trade shuffle/bootstrap, Circular/Stationary block bootstrap, Normal/Student-t parametric, MCSE',
    defaultUnit: 'USC / % / Probability',
    minSampleSize: 5,
  },
  {
    engineId: 'ENGINE_010',
    code: 'ENG-010',
    name: 'Risk of Ruin Engine',
    category: 'Ruin',
    formulaSummary: 'Exact gambler-ruin / Monte Carlo hitting-time probability for 25%/30%/50%/100% ruin barriers under net & stressed returns',
    defaultUnit: 'Probability [0,1]',
    minSampleSize: 5,
  },
  {
    engineId: 'ENGINE_011',
    code: 'ENG-011',
    name: 'Value at Risk (VaR) Engine',
    category: 'Tail Risk',
    formulaSummary: 'Historical quantile loss, Parametric Normal (mu - z*sigma), Cornish-Fisher expansion, & Monte Carlo VaR at 95%/99%/99.5%',
    defaultUnit: 'USC / %',
    minSampleSize: 5,
  },
  {
    engineId: 'ENGINE_012',
    code: 'ENG-012',
    name: 'Expected Shortfall (CVaR / ES) Engine',
    category: 'Tail Risk',
    formulaSummary: 'ES_alpha = average loss conditional on Loss >= VaR_alpha using discrete empirical tail-mass weighting (>= VaR guarantee)',
    defaultUnit: 'USC / %',
    minSampleSize: 5,
  },
  {
    engineId: 'ENGINE_013',
    code: 'ENG-013',
    name: 'Extreme Tail Risk & Stress Shock Engine',
    category: 'Tail Risk',
    formulaSummary: 'Hill tail index estimator, Peaks-Over-Threshold empirical severity, max loss vs std dev, gap/slippage shock scenarios',
    defaultUnit: 'Tail Index / USC / %',
    minSampleSize: 10,
  },
  {
    engineId: 'ENGINE_014',
    code: 'ENG-014',
    name: 'Correlation & Co-Movement Risk Engine',
    category: 'Correlation',
    formulaSummary: 'Pearson r, Spearman rho, Kendall tau, rolling correlation, and drawdown-regime correlation breakdown delta',
    defaultUnit: 'Correlation [-1,1]',
    minSampleSize: 5,
  },
  {
    engineId: 'ENGINE_015',
    code: 'ENG-015',
    name: 'Trade Dependence, Autocorrelation & Clustering Engine',
    category: 'Dependence',
    formulaSummary: 'Lag-1..5 ACF, Ljung-Box Q statistic, Wald-Wolfowitz runs test z-score, loss-cluster indicator, lower tail dependence',
    defaultUnit: 'Statistic / p-value',
    minSampleSize: 6,
  },
  {
    engineId: 'ENGINE_016',
    code: 'ENG-016',
    name: 'Out-of-Sample Validation Engine',
    category: 'Validation',
    formulaSummary: 'Strict chronological IS/OOS split: IS vs OOS decay ratio = (IS_metric - OOS_metric) / |IS_metric| with zero leakage guard',
    defaultUnit: 'Ratio / Degradation %',
    minSampleSize: 10,
  },
  {
    engineId: 'ENGINE_017',
    code: 'ENG-017',
    name: 'Walk-Forward Stability Engine',
    category: 'Validation',
    formulaSummary: 'Rolling and Anchored sequential folds measuring fold OOS expectancy stability, positive fold ratio, and parameter consistency',
    defaultUnit: 'Fold Matrix / Ratio',
    minSampleSize: 12,
  },
  {
    engineId: 'ENGINE_018',
    code: 'ENG-018',
    name: 'Parameter Sensitivity & Cliff-Risk Engine',
    category: 'Validation',
    formulaSummary: 'Neighbor grid gradient, plateau stability fraction, and local sharp-peak cliff-risk detection across parameter coordinates',
    defaultUnit: 'Plateau Score [0,1]',
    minSampleSize: 3,
  },
  {
    engineId: 'ENGINE_019',
    code: 'ENG-019',
    name: 'Overfitting Risk Detection Engine',
    category: 'Validation',
    formulaSummary: 'Composite score from IS-OOS decay, complexity/trade degrees-of-freedom ratio, parameter sensitivity cliff, and luck concentration',
    defaultUnit: 'Risk Score [0,100]',
    minSampleSize: 10,
  },
  {
    engineId: 'ENGINE_020',
    code: 'ENG-020',
    name: 'Look-Ahead & Temporal Leakage Audit Engine',
    category: 'Integrity',
    formulaSummary: 'Verifies entry/exit/feature/signal availability timestamps strictly satisfy feature_available_ts <= decision_ts <= entry_ts <= exit_ts',
    defaultUnit: 'Violation Count',
    minSampleSize: 1,
  },
  {
    engineId: 'ENGINE_021',
    code: 'ENG-021',
    name: 'Data Snooping & Selection Bias Engine',
    category: 'Integrity',
    formulaSummary: 'Tracks tested trial count M, effective independent trials, White Reality Check / Romano-Wolf style bootstrap penalty',
    defaultUnit: 'Adjusted p-value',
    minSampleSize: 5,
  },
  {
    engineId: 'ENGINE_022',
    code: 'ENG-022',
    name: 'Multiple Testing Correction & False Discovery Control Engine',
    category: 'Integrity',
    formulaSummary: 'Bonferroni, Holm-Bonferroni, Benjamini-Hochberg FDR, Deflated Sharpe Ratio (DSR), and Probability of Backtest Overfitting (PBO)',
    defaultUnit: 'Adjusted p / DSR / PBO',
    minSampleSize: 2,
  },
  {
    engineId: 'ENGINE_023',
    code: 'ENG-023',
    name: 'Confidence Intervals, Statistical Power & Sample Sufficiency Engine',
    category: 'Inference',
    formulaSummary: 't-CI & Bootstrap BCa/percentile CI, Beta-Binomial win-rate credible interval, two-sided power, and Minimum Detectable Effect',
    defaultUnit: 'Interval / Sample N',
    minSampleSize: 2,
  },
  {
    engineId: 'ENGINE_024',
    code: 'ENG-024',
    name: 'Market Regime & Volatility Risk Breakdown Engine',
    category: 'Regime Risk',
    formulaSummary: 'Stratifies expectancy, PF, drawdown, VaR/ES by verified EMP-010/EMP-009 regime, session, and ATR volatility bucket',
    defaultUnit: 'Stratified Table',
    minSampleSize: 2,
  },
  {
    engineId: 'ENGINE_025',
    code: 'ENG-025',
    name: 'Non-Normal Return & Fat-Tail Diagnostic Engine',
    category: 'Distribution',
    formulaSummary: 'QQ theoretical vs empirical normal quantiles, Kurtosis excess check, Tail Ratio (P95/|P05|), and Gaussian model failure alert',
    defaultUnit: 'Diagnostic / Tail Ratio',
    minSampleSize: 8,
  },
  {
    engineId: 'ENGINE_026',
    code: 'ENG-026',
    name: 'Strategy Robustness & Structural Fragility Engine',
    category: 'Robustness',
    formulaSummary: 'Leave-top-N-trades-out fragility, cost multiplier stress (1x/1.5x/2x/3x), noise perturbation, and composite Robustness Index',
    defaultUnit: 'Score [0,100]',
    minSampleSize: 5,
  },
  {
    engineId: 'ENGINE_027',
    code: 'ENG-027',
    name: 'Transaction Cost Sensitivity & Net Edge Erosion Engine',
    category: 'Cost Analysis',
    formulaSummary: 'Decomposes gross edge vs spread/commission/swap/slippage (tagged ACTUAL/ESTIMATED/ASSUMED) and solves breakeven cost ceiling',
    defaultUnit: 'USC / % / Breakeven Mult',
    minSampleSize: 1,
  },
  {
    engineId: 'ENGINE_028',
    code: 'ENG-028',
    name: 'Model Assumptions, Limitation & Drift Governance Engine',
    category: 'Governance',
    formulaSummary: 'Audits stationarity/independence/normality/cost assumptions, tracks model version drift, and flags invalid assumptions',
    defaultUnit: 'Violation Matrix',
    minSampleSize: 1,
  },
  {
    engineId: 'ENGINE_029',
    code: 'ENG-029',
    name: 'Independent Recalculation & Verification Engine',
    category: 'Audit',
    formulaSummary: 'Recomputes core metrics via independent Kahan-summation / alternate formula path and enforces 0% silent discrepancy tolerance',
    defaultUnit: 'Delta / PASS|FAIL',
    minSampleSize: 1,
  },
  {
    engineId: 'ENGINE_030',
    code: 'ENG-030',
    name: 'Quantitative Reporting, Escalation & Evidence Pack Engine',
    category: 'Reporting',
    formulaSummary: 'Compiles verifiable institutional evidence dossier with data/spec/code/seed hashes and escalation states for MGR-003/MGR-004/CEO-001',
    defaultUnit: 'Evidence Dossier',
    minSampleSize: 1,
  },
];

export interface InstitutionalGateDefinition {
  gateId: string;
  name: string;
  description: string;
  approvingAuthority: 'MGR-003' | 'MGR-004' | 'CEO-001';
  blocksOnFailure: boolean;
}

export const OFFICIAL_16_GATES: InstitutionalGateDefinition[] = [
  { gateId: 'GATE-01', name: 'Data Integrity & Temporal Audit', description: 'Zero corrupt timestamps, duplicate trade IDs, negative prices, or look-ahead leakage.', approvingAuthority: 'MGR-004', blocksOnFailure: true },
  { gateId: 'GATE-02', name: 'XAUUSD Cent Specification Verification', description: 'Explicitly verified contractSize, tickSize, tickValue, pipSize, and cent factor.', approvingAuthority: 'MGR-003', blocksOnFailure: true },
  { gateId: 'GATE-03', name: 'Minimum Sample Size & Power Gate', description: 'Sample sufficiency and statistical power verified against MDE threshold.', approvingAuthority: 'MGR-003', blocksOnFailure: true },
  { gateId: 'GATE-04', name: 'Net Positive Expectancy Gate', description: 'Positive net expectancy after ACTUAL/ESTIMATED spread, commission, swap, and slippage.', approvingAuthority: 'MGR-003', blocksOnFailure: true },
  { gateId: 'GATE-05', name: 'Cost Resilience Gate', description: 'Strategy maintains positive edge under 1.5x transaction cost stress.', approvingAuthority: 'MGR-003', blocksOnFailure: true },
  { gateId: 'GATE-06', name: 'Drawdown Ceiling Gate', description: 'Historical & Monte Carlo 95th percentile Max Drawdown within approved institutional ceiling.', approvingAuthority: 'MGR-003', blocksOnFailure: true },
  { gateId: 'GATE-07', name: 'Risk of Ruin Tolerance Gate', description: 'Probability of hitting 30%/50% ruin barrier remains strictly below policy tolerance.', approvingAuthority: 'MGR-003', blocksOnFailure: true },
  { gateId: 'GATE-08', name: 'Tail Risk (VaR / CVaR) Gate', description: 'Expected Shortfall (99%) and fat-tail severity within MGR-003 capital buffer.', approvingAuthority: 'MGR-003', blocksOnFailure: true },
  { gateId: 'GATE-09', name: 'Streak & Dependence Survival Gate', description: 'Dependence-aware consecutive loss streak risk does not breach daily/total drawdown halt.', approvingAuthority: 'MGR-003', blocksOnFailure: true },
  { gateId: 'GATE-10', name: 'Out-of-Sample Validation Gate', description: 'OOS expectancy & PF decay remain within acceptable generalization bounds.', approvingAuthority: 'MGR-004', blocksOnFailure: true },
  { gateId: 'GATE-11', name: 'Walk-Forward Stability Gate', description: 'Minimum positive fold percentage across rolling/anchored walk-forward windows.', approvingAuthority: 'MGR-004', blocksOnFailure: true },
  { gateId: 'GATE-12', name: 'Overfitting & Multiple-Testing Gate', description: 'DSR, BH-FDR, and PBO confirm edge is not explained by data snooping.', approvingAuthority: 'MGR-004', blocksOnFailure: true },
  { gateId: 'GATE-13', name: 'Structural Robustness Gate', description: 'Leave-top-trades-out fragility and parameter plateau stability pass minimum score.', approvingAuthority: 'MGR-004', blocksOnFailure: true },
  { gateId: 'GATE-14', name: 'Independent Recalculation Gate', description: 'ENG-029 secondary calculation path reconciles with zero unexplained discrepancy.', approvingAuthority: 'MGR-004', blocksOnFailure: true },
  { gateId: 'GATE-15', name: 'Model Governance & Drift Gate', description: 'Assumptions, limitations, and live-vs-backtest drift reviewed without critical alerts.', approvingAuthority: 'MGR-003', blocksOnFailure: true },
  { gateId: 'GATE-16', name: 'Executive Quantitative Release Sign-Off', description: 'Final non-self-approved institutional release sign-off by MGR-003 / CEO-001.', approvingAuthority: 'CEO-001', blocksOnFailure: true },
];

export interface Emp012PageMeta {
  id: string;
  number: number;
  title: string;
  subtitle: string;
  category: 'Overview' | 'Ingestion' | 'Performance' | 'Risk & Tail' | 'Validation' | 'Governance';
}

export const OFFICIAL_26_UI_PAGES: Emp012PageMeta[] = [
  { id: 'executive-dashboard', number: 1, title: 'Executive Quantitative Dashboard', subtitle: 'Institutional KPI summary, net edge, drawdown, ruin & gate readiness', category: 'Overview' },
  { id: 'dataset-upload-validation', number: 2, title: 'Dataset Upload & Validation Center', subtitle: 'CSV/JSON preview, schema audit, SHA-256 versioning & explicit confirmation', category: 'Ingestion' },
  { id: 'xauusd-cent-specs', number: 3, title: 'XAUUSD & Cent Account Specification Registry', subtitle: 'Contract size, tick/pip value, verified cent factor & fail-closed guard', category: 'Ingestion' },
  { id: 'data-cleaning-normalization', number: 4, title: 'Data Cleaning & Normalization Log', subtitle: 'Duplicate IDs, invalid OHLC/timestamps, partial fills & missing cost audit', category: 'Ingestion' },
  { id: 'descriptive-statistics', number: 5, title: 'Descriptive Statistics Overview', subtitle: 'ENG-001/002 full sample metrics, conditional probabilities & moments', category: 'Performance' },
  { id: 'expectancy-r-multiple', number: 6, title: 'Expectancy & R-Multiple Lab', subtitle: 'ENG-003 gross vs net expectancy, payoff ratio & R-multiple histogram', category: 'Performance' },
  { id: 'return-distribution', number: 7, title: 'Return Distribution & Moments Lab', subtitle: 'ENG-004/025 skewness, kurtosis, Jarque-Bera, QQ normality & fat tails', category: 'Performance' },
  { id: 'volatility-ratios', number: 8, title: 'Volatility & Risk-Adjusted Ratios', subtitle: 'ENG-005 Sharpe, Sortino, MAR, Ulcer, downside deviation & rolling vol', category: 'Performance' },
  { id: 'drawdown-underwater', number: 9, title: 'Drawdown & Underwater Analytics', subtitle: 'ENG-006 underwater curve, episode table, time-underwater & recovery', category: 'Risk & Tail' },
  { id: 'streak-probability', number: 10, title: 'Consecutive Streak Probability Lab', subtitle: 'ENG-007/008 exact IID & Markov dependence-adjusted loss/win streak matrix', category: 'Risk & Tail' },
  { id: 'monte-carlo-lab', number: 11, title: 'Monte Carlo Simulation Lab', subtitle: 'ENG-009 async job runner, fan chart, IID/Block/Parametric modes & MCSE', category: 'Risk & Tail' },
  { id: 'risk-of-ruin', number: 12, title: 'Risk of Ruin Studio', subtitle: 'ENG-010 ruin probability curves across 25%-100% thresholds & cost stresses', category: 'Risk & Tail' },
  { id: 'var-cvar-tail', number: 13, title: 'VaR, CVaR & Extreme Tail Risk Center', subtitle: 'ENG-011/012/013 multi-method VaR, Expected Shortfall & shock scenarios', category: 'Risk & Tail' },
  { id: 'correlation-dependence', number: 14, title: 'Correlation & Dependence Analytics', subtitle: 'ENG-014/015 Pearson/Spearman/Kendall, rolling correlation, ACF & clustering', category: 'Risk & Tail' },
  { id: 'out-of-sample', number: 15, title: 'Out-of-Sample Validation Center', subtitle: 'ENG-016 strict chronological IS vs OOS decay comparison & leakage shield', category: 'Validation' },
  { id: 'walk-forward', number: 16, title: 'Walk-Forward Stability Matrix', subtitle: 'ENG-017 rolling & anchored fold stability curves & degradation heat', category: 'Validation' },
  { id: 'parameter-sensitivity', number: 17, title: 'Parameter Sensitivity & Cliff Risk', subtitle: 'ENG-018 plateau fraction, neighbor drop-off & fragile peak alerts', category: 'Validation' },
  { id: 'overfitting-leakage', number: 18, title: 'Overfitting, Leakage & Data Snooping Audit', subtitle: 'ENG-019/020/021 composite overfitting score, look-ahead & trial bias', category: 'Validation' },
  { id: 'multiple-testing', number: 19, title: 'Multiple Testing & False Discovery Control', subtitle: 'ENG-022 Bonferroni, Holm, BH-FDR, Deflated Sharpe & PBO diagnostics', category: 'Validation' },
  { id: 'confidence-power', number: 20, title: 'Confidence Intervals, Power & Sample Sufficiency', subtitle: 'ENG-023 t/Bootstrap/Bayesian intervals, statistical power & MDE curve', category: 'Validation' },
  { id: 'regime-risk', number: 21, title: 'Market Regime Risk Breakdown', subtitle: 'ENG-024 regime/session/volatility conditional risk using verified tags', category: 'Validation' },
  { id: 'robustness-cost-erosion', number: 22, title: 'Robustness & Cost Erosion Lab', subtitle: 'ENG-026/027 leave-top-trades-out fragility & spread/slippage breakeven', category: 'Validation' },
  { id: 'independent-recalculation', number: 23, title: 'Independent Recalculation & Verification', subtitle: 'ENG-029 dual-path reconciliation diff table & zero-tolerance verification', category: 'Governance' },
  { id: 'institutional-gates-integrations', number: 24, title: 'Institutional Gates & Unit Integrations', subtitle: '16 MGR-003/MGR-004/CEO-001 approval gates & 8 inter-unit contracts', category: 'Governance' },
  { id: 'reports-evidence-ai', number: 25, title: 'Reports, Evidence Dossiers & Gemini Explainer', subtitle: 'ENG-030 CSV/JSON/Print PDF exports & verified-record Gemini explainer', category: 'Governance' },
  { id: 'settings-permissions', number: 26, title: 'Settings, RBAC Permissions & Audit Trail', subtitle: 'Role enforcement, rate limits, append-only audit chain & security matrix', category: 'Governance' },
];

export const EMP012_ROLES = [
  'CEO-001',
  'MGR-003',
  'MGR-004',
  'EMP-012',
  'EMP-005',
  'EMP-011',
  'EMP-015',
  'VIEWER',
] as const;

export type Emp012Role = (typeof EMP012_ROLES)[number];

export const EMP012_APPROVAL_AUTHORITIES: Emp012Role[] = ['CEO-001', 'MGR-003', 'MGR-004'];
