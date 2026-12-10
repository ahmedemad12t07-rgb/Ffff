/**
 * EMP-015 – Testing, Statistics & Performance Engineer
 * Official Institutional Constants, XAUUSD Cent Account Contract Model,
 * 7 Market Regimes, Lifecycle States, and Role Boundaries.
 */

export const EMP015_IDENTITY = {
  institution: 'SUPREME GOLD AI INSTITUTION',
  employeeId: 'EMP-015',
  officialNameEn: 'Testing, Statistics & Performance Engineer',
  officialNameAr: 'مهندس الاختبارات والإحصاءات والأداء',
  directManager: 'MGR-004',
  executiveAuthority: 'CEO-001',
  primaryInstrument: 'XAUUSD',
  supportedTimeframes: ['M15', 'H1', 'H4'] as const,
  targetAccountType: 'CENT_ACCOUNT' as const,
  accountCurrency: 'USC' as const, // US Cents (100 USC = 1 USD)
  approvalAuthority: false as const, // EMP-015 CANNOT approve strategies or itself
  version: '1.0.0',
} as const;

export type Emp015Timeframe = (typeof EMP015_IDENTITY.supportedTimeframes)[number];

export const EMP015_MARKET_REGIMES = [
  'TRENDING',
  'RANGING',
  'HIGH_VOLATILITY',
  'LOW_VOLATILITY',
  'NEWS_DRIVEN',
  'UNSTABLE',
  'UNKNOWN',
] as const;
export type Emp015MarketRegime = (typeof EMP015_MARKET_REGIMES)[number];

export const EMP015_DATA_CLASSIFICATIONS = [
  'VERIFIED_MARKET_DATA',
  'SYNTHETIC_TEST_DATA',
] as const;
export type Emp015DataClassification = (typeof EMP015_DATA_CLASSIFICATIONS)[number];

export const EMP015_DECISION_STATES = [
  'IMPLEMENTED',
  'CONNECTED',
  'TESTED',
  'PENDING',
  'BLOCKED',
  'REQUEST_MORE_DATA',
  'NO_TRADE',
  'FAILED',
  'NOT_RUN',
] as const;
export type Emp015DecisionState = (typeof EMP015_DECISION_STATES)[number];

export interface CentContractSpec {
  specId: string;
  symbol: 'XAUUSD';
  accountType: 'CENT_ACCOUNT';
  accountCurrency: 'USC';
  /** Standard XAUUSD lot = 100 oz; Cent Account typically 100 oz denominated in USC or 1 oz / 100 cents depending on broker. Must be explicitly verified, never guessed. */
  contractSizeOz: number;
  /** Cents per 1 USD (100 for Cent Account) */
  centsPerUsd: number;
  tickSize: number;
  /** Value of 1 tick per 1.00 lot in account currency (USC) */
  tickValueUsc: number;
  /** Price movement constituting 1 pip (typically 0.10 for XAUUSD) */
  pipSize: number;
  minLot: number;
  lotStep: number;
  maxLot: number;
  verified: boolean;
  source: string;
}

/**
 * Explicit baseline reference spec used ONLY when explicitly loaded/confirmed by operator
 * or matched from `emp011_broker_specifications` / `risk_profiles` in SQLite.
 * Never silently injected if the caller requests strict missing-spec validation.
 */
export const XAUUSD_CENT_REFERENCE_SPEC: CentContractSpec = {
  specId: 'XAUUSD-CENT-REF-V1',
  symbol: 'XAUUSD',
  accountType: 'CENT_ACCOUNT',
  accountCurrency: 'USC',
  contractSizeOz: 100,
  centsPerUsd: 100,
  tickSize: 0.01,
  tickValueUsc: 100, // 0.01 * 100 oz * 100 cents/USD = 100 USC ($1.00) per 1.00 cent-lot? Note: on Cent accounts 1 lot = 1/100 standard (1 oz) or 100 oz in USC. Explicitly parameterized!
  pipSize: 0.1,
  minLot: 0.01,
  lotStep: 0.01,
  maxLot: 50,
  verified: false,
  source: 'UNVERIFIED_TEMPLATE_REQUIRES_CONFIRMATION',
};

export const TIMEFRAME_MS: Record<Emp015Timeframe, number> = {
  M15: 15 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
};

export const MONTE_CARLO_DEFAULTS = {
  defaultPaths: 10_000,
  minPaths: 100,
  maxPaths: 50_000,
  defaultSeed: 15042026,
  maxDurationMs: 4_000,
  maxHorizonTrades: 2_000,
} as const;
