export type Emp006Timeframe = 'M15' | 'H1' | 'H4';
export type Emp006Role = 'INSTITUTION_ADMIN' | 'EMPLOYEE_006' | 'AUDITOR' | 'READ_ONLY_REVIEWER';
export type Emp006OperatingMode = 'HISTORICAL_RESEARCH' | 'QUANTITATIVE_BACKTEST' | 'DEMO_VALIDATION';
export type Emp006ReplayMode = 'ONLINE' | 'RETROSPECTIVE';
export type Emp006DataQualityStatus = 'VALID' | 'DEGRADED' | 'BLOCKED';
export type Emp006SourceType = 'HISTORICAL_CSV' | 'TWELVE_DATA' | 'SYNTHETIC_DEMO';

export type Emp006LevelType =
  | 'BSL'
  | 'SSL'
  | 'EQH'
  | 'EQL'
  | 'SWING_HIGH'
  | 'SWING_LOW'
  | 'PDH'
  | 'PDL'
  | 'PWH'
  | 'PWL'
  | 'SESSION_HIGH'
  | 'SESSION_LOW'
  | 'INTERNAL_LIQUIDITY'
  | 'EXTERNAL_LIQUIDITY'
  | 'RANGE_HIGH'
  | 'RANGE_LOW'
  | 'RANGE_MIDPOINT'
  | 'CLUSTER_ZONE';

export type Emp006EventCategory =
  | 'SWEEP'
  | 'BREAKOUT'
  | 'FAILED_BREAKOUT'
  | 'RECLAIM'
  | 'REJECTION'
  | 'REPEATED_SWEEP'
  | 'OVERLAP'
  | 'INTRABAR_AMBIGUOUS';

export type Emp006EventState =
  | 'OBSERVED'
  | 'CANDIDATE'
  | 'CONFIRMED'
  | 'INVALIDATED'
  | 'EXPIRED'
  | 'UNVERIFIABLE';

export interface Emp006AlgorithmParams {
  versionId: string;
  instrument: 'XAUUSD';
  tickSize: number;
  pipSize: number;
  pointDecimals: number;
  atrPeriod: number;
  swing: {
    leftWindowBars: number;
    rightWindowBars: number;
    causalDelayStrict: boolean;
  };
  equalLevels: {
    alphaAtr: number;
    epsilonCapPrice: number;
    minTouches: number;
    clusterWindowBars: number;
  };
  zones: {
    mergeMultiplierAtr: number;
    preserveOriginReferenceIds: boolean;
  };
  events: {
    minSweepDepthAtr: number;
    sweepMaxCloseBeyondLevelAtr: number;
    breakoutMinCloseBeyondLevelAtr: number;
    breakoutContinuationBars: number;
    failedBreakoutMaxBars: number;
    reclaimBars: number;
    levelExpiryBarsM15: number;
    levelExpiryBarsH1: number;
    levelExpiryBarsH4: number;
    maxTestsBeforeExhaustion: number;
    invalidateOnFullBodyCloseBeyondAtr: number;
  };
  behavior: {
    displacementRangeAtrThreshold: number;
    displacementBodyRatioThreshold: number;
    followThroughObservationBars: number;
    mfeMaeHorizonBars: number;
    fvgMinGapAtr: number;
  };
  microstructure: {
    spreadAnomalyZThreshold: number;
    maxQuoteDesyncSeconds: number;
    tickVolumeIsNonExchangeDisclaimer: boolean;
    comexSpotSeparated: boolean;
  };
  validation: {
    bootstrapIterations: number;
    blockSizeBars: number;
    confidenceLevel: number;
    multipleTestingAlpha: number;
    driftPsiThreshold: number;
    minEffectiveSampleSize: number;
  };
}

export interface CsvColumnMapping {
  timestamp: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume?: string;
  bid?: string;
  ask?: string;
  bidTimestamp?: string;
  askTimestamp?: string;
  source?: string;
  feedDomain?: string;
}

export interface Emp006Candle {
  index: number;
  tsMs: number;
  utcIso: string;
  nyDate: string;
  nyHour: number;
  nyIsDst: boolean;
  session: 'ASIA' | 'LONDON' | 'NY_AM' | 'NY_PM' | 'ROLLOVER';
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  bid: number | null;
  ask: number | null;
  spread: number | null;
  atr: number;
  sourceId: string;
  feedDomain: 'SPOT_XAUUSD' | 'COMEX_FUTURES';
  priceBasis: 'BID_ASK_MID' | 'OHLC_PROXY';
}

export interface Emp006DataIssue {
  code: string;
  severity: 'ERROR' | 'WARN';
  barIndex: number | null;
  timestampIso: string | null;
  message: string;
}

export interface Emp006DatasetRecord {
  datasetId: string;
  name: string;
  instrument: 'XAUUSD';
  timeframe: Emp006Timeframe;
  sourceType: Emp006SourceType;
  isSyntheticDemo: boolean;
  candleCount: number;
  startIso: string;
  endIso: string;
  qualityStatus: Emp006DataQualityStatus;
  datasetHash: string;
  storageMode: 'TEMP_LOCAL_B2_NOT_BOUND' | 'BACKBLAZE_B2' | 'TEMP_LOCAL_GCS_NOT_BOUND' | 'CLOUD_STORAGE';
  storagePath: string;
  gcsTargetUri: string;
  issues: Emp006DataIssue[];
  stats: {
    gapCount: number;
    duplicateCount: number;
    ohlcViolationCount: number;
    jumpOutlierCount: number;
    mixedSourceCount: number;
    comexSpotMixedCount: number;
    bidAskQuoteCount: number;
    quoteDesyncCount: number;
    dstTransitionDays: number;
  };
  candles: Emp006Candle[];
  ownerUid: string;
  createdAt: string;
}

export interface Emp006LiquidityLevel {
  levelId: string;
  datasetId: string;
  timeframe: Emp006Timeframe;
  levelType: Emp006LevelType;
  side: 'BUY_SIDE' | 'SELL_SIDE' | 'NEUTRAL';
  scope: 'INTERNAL' | 'EXTERNAL' | 'RANGE';
  price: number;
  zoneLow: number;
  zoneHigh: number;
  epsilonUsed: number;
  touchCount: number;
  testCount: number;
  originReferenceIds: string[];
  creationBarIndex: number;
  confirmationBarIndex: number;
  availabilityBarIndex: number;
  creationTimeIso: string;
  confirmationTimeIso: string;
  availabilityTimeIso: string;
  expiryBarIndex: number;
  status: 'ACTIVE' | 'SWEPT' | 'BROKEN' | 'EXPIRED' | 'INVALIDATED';
  ageBars: number;
  sessionTag: string;
  modelVersion: string;
  notes: string;
}

export interface Emp006StateTransition {
  transitionId: string;
  eventId: string;
  fromState: Emp006EventState | null;
  toState: Emp006EventState;
  barIndex: number;
  timestampIso: string;
  reason: string;
  actorUid: string;
  createdAt: string;
}

export interface Emp006LiquidityEvent {
  eventId: string;
  datasetId: string;
  timeframe: Emp006Timeframe;
  levelId: string;
  levelType: Emp006LevelType;
  levelPrice: number;
  eventCategory: Emp006EventCategory;
  direction: 'BEARISH_SWEEP' | 'BULLISH_SWEEP' | 'BULLISH_BREAKOUT' | 'BEARISH_BREAKOUT' | 'AMBIGUOUS';
  state: Emp006EventState;
  triggerBarIndex: number;
  confirmationBarIndex: number | null;
  availabilityBarIndex: number;
  triggerTimeIso: string;
  confirmationTimeIso: string | null;
  availabilityTimeIso: string;
  bslDepth: number;
  sslDepth: number;
  sweepDepth: number;
  normalizedDepth: number;
  atrAtEvent: number;
  priceBasis: 'BID_ASK_MID' | 'OHLC_PROXY';
  intrabarAmbiguous: boolean;
  ambiguityReason: string | null;
  repeatCount: number;
  overlapEventIds: string[];
  heuristicQualityScore: number; // Strictly heuristic; never exposed as calibrated probability
  modelVersion: string;
  transitions: Emp006StateTransition[];
}

export interface Emp006BehaviorMetrics {
  eventId: string;
  levelId: string;
  eventCategory: Emp006EventCategory;
  direction: Emp006LiquidityEvent['direction'];
  observationComplete: boolean;
  observationHorizonBars: number;
  availableBarsAfterEvent: number;
  blockedReason: string | null;
  rangeRatio: number;
  bodyRatio: number; // Safe when High == Low -> 0
  displacementDetected: boolean;
  followThroughOutcome: 'CONTINUATION' | 'REVERSAL' | 'CHOP' | 'BLOCKED_INCOMPLETE_WINDOW';
  followThroughReturnAtr: number | null;
  mfePricePoints: number | null; // Signed favorable excursion (>= 0 or signed)
  mfeAtr: number | null;
  mfeTimestampIso: string | null;
  maePricePoints: number | null;
  maeAtr: number | null;
  maeTimestampIso: string | null;
  barsToReversal: number | null;
  voidFvgDetected: boolean;
  voidFvgTop: number | null;
  voidFvgBottom: number | null;
  priceBasis: 'BID_ASK_MID' | 'OHLC_PROXY';
  researchHypotheses: Array<{
    tag: 'RESEARCH_HYPOTHESIS';
    label: 'INDUCEMENT_PATTERN' | 'LIQUIDITY_MAGNET_DRAW';
    rationale: string;
    requiresValidation: true;
  }>;
}

export interface Emp006MtfAlignmentReport {
  alignmentId: string;
  h4DatasetId: string | null;
  h1DatasetId: string | null;
  m15DatasetId: string | null;
  timeframeCompletions: Array<{
    timeframe: Emp006Timeframe;
    barCount: number;
    latestCompletedBarIso: string | null;
  }>;
  crossTfMatches: Array<{
    matchId: string;
    higherTf: Emp006Timeframe;
    lowerTf: Emp006Timeframe;
    higherLevelId: string;
    lowerLevelId: string;
    higherLevelType: Emp006LevelType;
    lowerLevelType: Emp006LevelType;
    priceDelta: number;
    sharedOriginIds: string[];
    deduplicatedCountedOnce: boolean;
    availableAtIso: string;
  }>;
  deduplicatedLiquidityCount: number;
  rawOverlapCount: number;
  conflicts: Array<{
    conflictId: string;
    higherTf: Emp006Timeframe;
    lowerTf: Emp006Timeframe;
    higherBias: string;
    lowerBias: string;
    description: string;
    severity: 'LOW' | 'MEDIUM' | 'HIGH';
  }>;
  dependencyGraph: {
    nodes: Array<{ id: string; timeframe: Emp006Timeframe; label: string; category: string }>;
    edges: Array<{ from: string; to: string; relation: string; deduplicated: boolean }>;
  };
}

export interface Emp006MicrostructureReport {
  datasetId: string;
  timeframe: Emp006Timeframe;
  hasRealBidAsk: boolean;
  spreadStats: {
    meanSpread: number | null;
    medianSpread: number | null;
    p95Spread: number | null;
    maxSpread: number | null;
    anomalyCount: number;
  };
  quoteSyncStats: {
    desyncCount: number;
    invertedQuoteCount: number;
    maxDesyncSecondsAllowed: number;
  };
  tickVolumeMetrics: {
    totalTickVolume: number;
    meanTickVolume: number;
    disclaimer: string;
    isExchangeVolume: false;
  };
  comexSpotIsolation: {
    spotBars: number;
    comexBars: number;
    isolatedCleanly: boolean;
    warning: string | null;
  };
  orderBookVerification: {
    snapshotAvailable: false;
    status: 'UNVERIFIABLE';
    rule: string;
  };
  spreadAnomalies: Array<{
    barIndex: number;
    timestampIso: string;
    spread: number;
    zScore: number;
    session: string;
  }>;
}

export interface Emp006BaselineResult {
  baselineId: 'UNCONDITIONAL_FOLLOW' | 'SIMPLE_LEVEL_CROSSING' | 'VOLATILITY_MATCHED' | 'SESSION_MATCHED';
  name: string;
  sampleCount: number;
  meanReversalAtr: number;
  hitRate: number;
  deltaVsModelAtr: number;
  pValueVsModel: number;
}

export interface Emp006SplitMetrics {
  splitName: 'TRAINING' | 'VALIDATION' | 'OUT_OF_SAMPLE' | 'WALK_FORWARD_FOLD_1' | 'WALK_FORWARD_FOLD_2';
  barStartIndex: number;
  barEndIndex: number;
  startIso: string;
  endIso: string;
  eventCount: number;
  precision: number;
  recall: number | null; // null if no independent labels provided
  falsePositiveRate: number;
  meanReversalAtr: number;
  brierScore: number | null;
}

export interface Emp006ValidationRun {
  runId: string;
  datasetId: string;
  timeframe: Emp006Timeframe;
  mode: Emp006ReplayMode;
  modelVersion: string;
  configHash: string;
  datasetHash: string;
  reproducibilityHash: string;
  sampleCounts: {
    totalEvents: number;
    confirmedEvents: number;
    sweeps: number;
    breakouts: number;
    failedBreakouts: number;
    effectiveSampleSize: number;
    lowSampleWarning: boolean;
  };
  detectionMetrics: {
    precision: number;
    recall: number | null;
    recallNote: string;
    falsePositiveRate: number;
  };
  calibration: {
    calibratedModelFitted: boolean;
    brierScore: number | null;
    expectedCalibrationError: number | null;
    bins: Array<{ binLabel: string; count: number; meanPredicted: number; observedFrequency: number }>;
    heuristicGuardNotice: string;
  };
  confidenceIntervals: {
    confidenceLevel: number;
    blockBootstrapIterations: number;
    blockSizeBars: number;
    reversalHitRateCi: [number, number];
    meanReversalAtrCi: [number, number];
    sweepFalseBreakoutRatioCi: [number, number];
  };
  baselines: Emp006BaselineResult[];
  splits: Emp006SplitMetrics[];
  multipleTesting: {
    hypothesesTested: number;
    bonferroniAlpha: number;
    benjaminiHochbergRejectedCount: number;
    details: Array<{
      hypothesis: string;
      rawPValue: number;
      bhThreshold: number;
      bonferroniPass: boolean;
      bhPass: boolean;
    }>;
  };
  driftMonitoring: {
    psiDepthScore: number;
    psiThreshold: number;
    driftDetected: boolean;
    baselinePeriodMeanDepth: number;
    recentPeriodMeanDepth: number;
  };
  lookaheadAudit: {
    checkedLevels: number;
    checkedEvents: number;
    zeroLookaheadViolations: boolean;
    violations: string[];
  };
  createdAt: string;
}

export interface Emp006BacktestResult {
  backtestId: string;
  datasetId: string;
  timeframe: Emp006Timeframe;
  mode: Emp006OperatingMode;
  modelVersion: string;
  reproducibilityHash: string;
  liveTradingProhibitedNotice: string;
  totalSimulatedSetups: number;
  sweepReversalWinRate: number;
  breakoutContinuationWinRate: number;
  expectancyAtr: number;
  profitFactor: number;
  maxSimulatedDrawdownAtr: number;
  setups: Array<{
    setupId: string;
    eventId: string;
    setupType: 'SWEEP_RECLAIM_RESEARCH' | 'BREAKOUT_CONTINUATION_RESEARCH';
    entryBarIndex: number;
    entryTimeIso: string;
    entryPrice: number;
    exitBarIndex: number;
    exitTimeIso: string;
    exitPrice: number;
    pnlAtr: number;
    mfeAtr: number;
    maeAtr: number;
  }>;
  createdAt: string;
}

export interface Emp006ReplayFrame {
  cursorBarIndex: number;
  cursorTimeIso: string;
  mode: Emp006ReplayMode;
  visibleCandlesCount: number;
  visibleLevels: Emp006LiquidityLevel[];
  visibleEvents: Emp006LiquidityEvent[];
  hiddenFutureLevelsCount: number;
  hiddenFutureEventsCount: number;
  replayHash: string;
}

export interface Emp006ModelVersionRecord {
  versionId: string;
  configJson: string;
  configHash: string;
  changeReason: string;
  approvalStatus: 'PENDING_AUDIT' | 'APPROVED' | 'REJECTED';
  createdByUid: string;
  reviewedByUid: string | null;
  reviewNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Emp006ReportRecord {
  reportId: string;
  datasetId: string;
  timeframe: Emp006Timeframe;
  validationRunId: string;
  modelVersion: string;
  reportHash: string;
  ownerUid: string;
  sections: Array<{
    sectionNumber: number;
    title: string;
    status: 'VERIFIED' | 'ADVISORY' | 'BLOCKED' | 'UNVERIFIABLE';
    summary: string;
    metrics: Record<string, unknown>;
  }>;
  createdAt: string;
}

export interface Emp006ContractPacket {
  packetId: string;
  contractVersion: string;
  sourceEmployee: 'EMP-006';
  targetEmployee: string;
  contractType: string;
  instrument: 'XAUUSD';
  timeframe: Emp006Timeframe;
  datasetId: string;
  modelVersion: string;
  liveTradingAuthority: false;
  payloadHash: string;
  payload: Record<string, unknown>;
  createdByUid: string;
  createdAt: string;
}

export interface Emp006FailureRecord {
  failureId: string;
  component: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  errorCode: string;
  message: string;
  recoveryAction: string;
  resolved: boolean;
  createdAt: string;
}

export interface Emp006TestCaseResult {
  testId: string;
  category: 'UNIT_01' | 'UNIT_02' | 'UNIT_03' | 'UNIT_04' | 'UNIT_05' | 'UNIT_06' | 'UNIT_07' | 'UNIT_08' | 'SECURITY' | 'INTEGRATION';
  objective: string;
  inputSummary: string;
  expectedResult: string;
  actualResult: string;
  executionTimestamp: string;
  testVersion: string;
  evidence: string;
  status: 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT RUN';
}
