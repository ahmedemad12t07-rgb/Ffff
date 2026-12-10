/**
 * EMP-013 – TITAN EXECUTION INTEGRITY MONITOR (Version 2.0)
 * Official Identity, Operating Modes, Order State Machine, 18 Mandatory Engines,
 * HALT Workflow, 12 Reports, 18 UI Pages, 7 RBAC Roles, and 35 Acceptance Tests.
 */

export const EMP013_IDENTITY = {
  institution: 'SUPREME GOLD AI INSTITUTION',
  employeeId: 'EMP-013',
  officialName: 'TITAN EXECUTION INTEGRITY MONITOR',
  directManager: 'MGR-003',
  directManagerTitle: 'DIRECTOR OF RISK & CAPITAL PROTECTION',
  independentAuditor: 'MGR-004 / EMP-014',
  executiveAuthority: 'CEO-001',
  executiveAuthorityTitle: 'SUPREME AI CEO',
  specialization: 'XAUUSD Execution Integrity, Broker Verification & Reconciliation',
  primaryInstrument: 'XAUUSD',
  version: '2.0.0',
} as const;

export const OPERATING_MODES = ['SIMULATION', 'PAPER', 'DEMO'] as const;
export type OperatingMode = (typeof OPERATING_MODES)[number];

export const ORDER_STATES = [
  'CREATED',
  'VALIDATION_PENDING',
  'VALIDATED',
  'SUBMITTED',
  'ACKNOWLEDGED',
  'PARTIALLY_FILLED',
  'FILLED',
  'REJECTED',
  'CANCELLED',
  'UNKNOWN',
  'RECONCILIATION_REQUIRED',
  'VERIFIED',
] as const;
export type OrderState = (typeof ORDER_STATES)[number];

export const ALLOWED_ORDER_TRANSITIONS: Record<OrderState, readonly OrderState[]> = {
  CREATED: ['VALIDATION_PENDING', 'REJECTED', 'CANCELLED'],
  VALIDATION_PENDING: ['VALIDATED', 'REJECTED', 'CANCELLED'],
  VALIDATED: ['SUBMITTED', 'REJECTED', 'CANCELLED'],
  SUBMITTED: ['ACKNOWLEDGED', 'PARTIALLY_FILLED', 'FILLED', 'REJECTED', 'CANCELLED', 'UNKNOWN', 'RECONCILIATION_REQUIRED'],
  ACKNOWLEDGED: ['PARTIALLY_FILLED', 'FILLED', 'REJECTED', 'CANCELLED', 'UNKNOWN', 'RECONCILIATION_REQUIRED'],
  PARTIALLY_FILLED: ['PARTIALLY_FILLED', 'FILLED', 'CANCELLED', 'UNKNOWN', 'RECONCILIATION_REQUIRED'],
  FILLED: ['RECONCILIATION_REQUIRED', 'VERIFIED'],
  REJECTED: ['RECONCILIATION_REQUIRED'],
  CANCELLED: ['RECONCILIATION_REQUIRED', 'VERIFIED'],
  UNKNOWN: ['RECONCILIATION_REQUIRED'], // NEVER auto-retry to SUBMITTED
  RECONCILIATION_REQUIRED: ['PARTIALLY_FILLED', 'FILLED', 'REJECTED', 'CANCELLED', 'VERIFIED'],
  VERIFIED: [], // Terminal verified state
};

export const RECONCILIATION_OUTCOMES = [
  'MATCHED',
  'MISMATCHED',
  'PARTIALLY_MATCHED',
  'UNKNOWN',
  'DATA_MISSING',
  'RECONCILIATION_FAILED',
] as const;
export type ReconciliationOutcome = (typeof RECONCILIATION_OUTCOMES)[number];

export const HALT_STATES = [
  'NORMAL',
  'HALT_REQUESTED',
  'HALT_ACTIVE',
  'HALT_FAILED',
  'HALT_CLEARED',
  'RESUME_PENDING',
  'RESUMED',
] as const;
export type HaltState = (typeof HALT_STATES)[number];

export const HALT_REASONS = [
  'DUPLICATE_ORDER',
  'UNKNOWN_ORDER',
  'MISSING_SL',
  'INVALID_VOLUME',
  'BROKER_STATE_MISMATCH',
  'CONNECTION_FAILURE',
  'UNVERIFIED_EXECUTION',
  'MISSING_EVIDENCE',
  'INVALID_CONTRACT_SPEC',
] as const;
export type HaltReason = (typeof HALT_REASONS)[number];

export const EMP013_ROLES = [
  'CEO',
  'RISK_MANAGER',
  'EXECUTION_MONITOR',
  'INDEPENDENT_AUDITOR',
  'TEST_ENGINEER',
  'SYSTEM_ADMIN',
  'READ_ONLY_VIEWER',
] as const;
export type Emp013Role = (typeof EMP013_ROLES)[number];

export const INTEGRATION_STATUSES = [
  'NOT_CONFIGURED',
  'CONFIGURED',
  'CONNECTED',
  'FAILED',
  'DEGRADED',
] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

export interface Emp013EngineMeta {
  code: string;
  engineId: string;
  name: string;
  nameAr: string;
  category: string;
  description: string;
}

export const OFFICIAL_18_ENGINES: Emp013EngineMeta[] = [
  { code: 'ENG-001', engineId: 'ORDER_LIFECYCLE_MONITOR', name: 'Order Lifecycle Monitor', nameAr: 'مراقب دورة حياة الأوامر', category: 'Lifecycle', description: 'Enforces legal 12-state transitions, blocks SUBMITTED->VERIFIED shortcuts and UNKNOWN auto-resends.' },
  { code: 'ENG-002', engineId: 'BROKER_ACKNOWLEDGMENT_VALIDATOR', name: 'Broker Acknowledgment Validator', nameAr: 'مدقق تأكيدات الوسيط', category: 'Broker', description: 'Validates broker ACK linkage, response latency SLA, and duplicate/late acknowledgments.' },
  { code: 'ENG-003', engineId: 'DUPLICATE_ORDER_DETECTION', name: 'Duplicate Order Detection', nameAr: 'كاشف الأوامر المكررة', category: 'Idempotency', description: 'Enforces TASK_ID, ORDER_ID, IDEMPOTENCY_KEY, BROKER_ORDER_ID, and Execution Event deduplication.' },
  { code: 'ENG-004', engineId: 'EXECUTION_PRICE_VALIDATOR', name: 'Execution Price Validator', nameAr: 'مدقق سعر التنفيذ', category: 'Pricing', description: 'Validates fill prices against bid/ask quote bounds, stale quote timestamps, and tick/digit precision.' },
  { code: 'ENG-005', engineId: 'SLIPPAGE_INTELLIGENCE_ENGINE', name: 'Slippage Intelligence Engine', nameAr: 'محرك ذكاء الانزلاق السعري', category: 'Execution Quality', description: 'Decimal-exact BUY (Fill - RefAsk) and SELL (RefBid - Fill) slippage tracking and anomaly detection.' },
  { code: 'ENG-006', engineId: 'SPREAD_INTEGRITY_MONITOR', name: 'Spread Integrity Monitor', nameAr: 'مراقب سلامة السبريد', category: 'Market Quality', description: 'Tracks Ask - Bid spread widening vs baseline and stale quote conditions.' },
  { code: 'ENG-007', engineId: 'VOLUME_LOT_VALIDATOR', name: 'Volume & Lot Validator', nameAr: 'مدقق الحجم واللوت', category: 'Specification', description: 'Validates requested and filled lots against min/max/step rules of verified XAUUSD specs.' },
  { code: 'ENG-008', engineId: 'STOP_LOSS_INTEGRITY_MONITOR', name: 'Stop Loss Integrity Monitor', nameAr: 'مراقب سلامة وقف الخسارة', category: 'Risk Protection', description: 'Audits Requested SL vs Actual SL; triggers critical incident and HALT_REQUESTED on missing SL.' },
  { code: 'ENG-009', engineId: 'TAKE_PROFIT_VALIDATOR', nameAr: 'مدقق جني الأرباح', name: 'Take Profit Validator', category: 'Risk Protection', description: 'Compares Requested TP vs Actual TP and checks stopLevel/freezeLevel validity.' },
  { code: 'ENG-010', engineId: 'PARTIAL_FILL_MONITOR', name: 'Partial Fill Monitor', nameAr: 'مراقب التنفيذ الجزئي', category: 'Fills', description: 'Fill Ledger weighted average price, remaining volume, out-of-order fills, and cancel-after-partial audit.' },
  { code: 'ENG-011', engineId: 'REJECTED_ORDER_ANALYZER', name: 'Rejected Order Analyzer', nameAr: 'محلل الأوامر المرفوضة', category: 'Diagnostics', description: 'Classifies broker rejections, identifies systemic causes, and raises failure alerts.' },
  { code: 'ENG-012', engineId: 'POSITION_RECONCILIATION_ENGINE', name: 'Position Reconciliation Engine', nameAr: 'محرك مطابقة المراكز', category: 'Reconciliation', description: '5-way reconciliation across internal orders, broker orders, fills, open positions, and account state.' },
  { code: 'ENG-013', engineId: 'ACCOUNT_STATE_CONSISTENCY_MONITOR', name: 'Account State Consistency Monitor', nameAr: 'مراقب اتساق حالة الحساب', category: 'Account', description: 'Validates equity = balance + floating PnL, free margin, currency consistency, and balance jumps.' },
  { code: 'ENG-014', engineId: 'CONNECTION_FAILURE_MONITOR', name: 'Connection Failure Monitor', nameAr: 'مراقب انقطاع الاتصال والتعافي', category: 'Connectivity', description: 'Monitors heartbeat, latency, safe exponential backoff retries, and post-recovery reconciliation gates.' },
  { code: 'ENG-015', engineId: 'EXECUTION_INCIDENT_REGISTRY', name: 'Execution Incident Registry', nameAr: 'سجل حوادث التنفيذ', category: 'Incidents', description: 'Classifies, deduplicates, escalates, and tracks execution incidents and SLA timers.' },
  { code: 'ENG-016', engineId: 'EXECUTION_COST_ANALYZER', name: 'Execution Cost Analyzer', nameAr: 'محلل تكلفة التنفيذ', category: 'Costs', description: 'Computes spread, adverse slippage, commission, and swap costs in verified account currency.' },
  { code: 'ENG-017', engineId: 'EMERGENCY_EXECUTION_PROTECTION', name: 'Emergency Execution Protection', nameAr: 'نظام الحماية الطارئة HALT', category: 'Emergency', description: 'Manages separated-duty HALT_REQUESTED->HALT_ACTIVE/FAILED->RESUME_PENDING->RESUMED workflows.' },
  { code: 'ENG-018', engineId: 'POST_EXECUTION_VERIFICATION', name: 'Post Execution Verification', nameAr: 'التحقق النهائي بعد التنفيذ', category: 'Verification', description: 'Final gate blocking VERIFIED until fills, SL/TP, 5-way reconciliation, account consistency, and evidence pass.' },
];

export const OFFICIAL_12_REPORTS = [
  'DAILY_EXECUTION_INTEGRITY_REPORT',
  'BROKER_CONNECTION_REPORT',
  'SLIPPAGE_AND_SPREAD_REPORT',
  'ORDER_RECONCILIATION_REPORT',
  'EXECUTION_INCIDENT_REPORT',
  'DUPLICATE_ORDER_REPORT',
  'EXECUTION_COST_REPORT',
  'MONTHLY_EXECUTION_RELIABILITY_REPORT',
  'UNKNOWN_ORDERS_REPORT',
  'SL_TP_INTEGRITY_REPORT',
  'ACCOUNT_CONSISTENCY_REPORT',
  'RECOVERY_REPORT',
] as const;
export type Emp013ReportType = (typeof OFFICIAL_12_REPORTS)[number];

export interface Emp013PageMeta {
  id: string;
  number: number;
  titleEn: string;
  titleAr: string;
  category: 'Overview' | 'Lifecycle' | 'Integrity' | 'Protection' | 'Governance';
}

export const OFFICIAL_18_UI_PAGES: Emp013PageMeta[] = [
  { id: 'executive-dashboard', number: 1, titleEn: 'Executive Execution Dashboard', titleAr: 'لوحة القيادة التنفيذية للتنفيذ', category: 'Overview' },
  { id: 'order-lifecycle', number: 2, titleEn: 'Order Lifecycle', titleAr: 'دورة حياة الأوامر', category: 'Lifecycle' },
  { id: 'live-execution-monitor', number: 3, titleEn: 'Live Execution Monitor', titleAr: 'مراقب التنفيذ الحي', category: 'Lifecycle' },
  { id: 'broker-connectivity', number: 4, titleEn: 'Broker Connectivity', titleAr: 'اتصال الوسيط والتعافي', category: 'Lifecycle' },
  { id: 'duplicate-detection', number: 5, titleEn: 'Duplicate Detection', titleAr: 'كشف التكرار ومنع التضارب', category: 'Integrity' },
  { id: 'slippage-spread', number: 6, titleEn: 'Slippage & Spread', titleAr: 'الانزلاق والسبريد', category: 'Integrity' },
  { id: 'partial-fills', number: 7, titleEn: 'Partial Fills', titleAr: 'التنفيذ الجزئي وسجل الصفقات', category: 'Integrity' },
  { id: 'sl-tp-verification', number: 8, titleEn: 'SL/TP Verification', titleAr: 'التحقق من SL و TP', category: 'Integrity' },
  { id: 'positions-reconciliation', number: 9, titleEn: 'Positions Reconciliation', titleAr: 'مطابقة المراكز والأوامر', category: 'Integrity' },
  { id: 'account-consistency', number: 10, titleEn: 'Account Consistency', titleAr: 'اتساق حالة الحساب', category: 'Integrity' },
  { id: 'incident-center', number: 11, titleEn: 'Incident Center', titleAr: 'مركز الحوادث والتصعيد', category: 'Protection' },
  { id: 'emergency-halt-center', number: 12, titleEn: 'Emergency HALT Center', titleAr: 'مركز الإيقاف الطارئ HALT', category: 'Protection' },
  { id: 'execution-cost-analysis', number: 13, titleEn: 'Execution Cost Analysis', titleAr: 'تحليل تكلفة التنفيذ', category: 'Protection' },
  { id: 'contract-specifications', number: 14, titleEn: 'Contract Specifications', titleAr: 'مواصفات عقد XAUUSD و Cent', category: 'Protection' },
  { id: 'audit-evidence', number: 15, titleEn: 'Audit Evidence', titleAr: 'سجل الأدلة غير القابل للتعديل', category: 'Governance' },
  { id: 'test-center', number: 16, titleEn: 'Test Center', titleAr: 'مركز الاختبارات (35 اختباراً)', category: 'Governance' },
  { id: 'reports', number: 17, titleEn: 'Reports', titleAr: 'التقارير الرسمية الاثنا عشر', category: 'Governance' },
  { id: 'settings-permissions', number: 18, titleEn: 'Settings & Permissions', titleAr: 'الإعدادات والصلاحيات والتكامل', category: 'Governance' },
];

export const EMP013_INSTITUTIONAL_PEERS = [
  { unitId: 'MGR-002', name: 'Director of Strategy & Opportunities', role: 'Order Origin Authority (Requires Signed Credentials)' },
  { unitId: 'MGR-003', name: 'Director of Risk & Capital Protection', role: 'Direct Manager & Risk Incident Escalation Target' },
  { unitId: 'EMP-011', name: 'Supreme Capital Management Specialist', role: 'Lot Sizing & Margin Authority (Never Overridden)' },
  { unitId: 'EMP-012', name: 'Supreme Quantitative Risk & Probability Analyst', role: 'Slippage/Cost Feed Consumer (Never Replaced)' },
  { unitId: 'MGR-004', name: 'Director of Audit & Quality', role: 'Independent Governance & HALT Resume Auditor' },
  { unitId: 'EMP-014', name: 'Independent Execution Auditor', role: 'Evidence Dossier & Reconciliation Consumer' },
  { unitId: 'EMP-015', name: 'Institutional Testing & QA Engineer', role: '35-Test Acceptance Suite & Telemetry Consumer' },
  { unitId: 'CEO-001', name: 'SUPREME AI CEO', role: 'Ultimate Executive Escalation & HALT Resume Sign-off' },
] as const;

export interface AcceptanceTestCatalogItem {
  testId: string;
  category: 'UNIT' | 'INTEGRATION' | 'SECURITY' | 'ADVERSARIAL' | 'RECOVERY';
  title: string;
  expectedResult: string;
}

export const OFFICIAL_35_TESTS_CATALOG: AcceptanceTestCatalogItem[] = [
  { testId: 'TEST-001', category: 'UNIT', title: 'Legal 12-State Lifecycle Progression (CREATED -> VERIFIED)', expectedResult: 'Transitions succeed only with valid evidence and reconciliation match.' },
  { testId: 'TEST-002', category: 'UNIT', title: 'Block Illegal State Jump (SUBMITTED -> VERIFIED)', expectedResult: 'Rejected with ERR_ILLEGAL_STATE_TRANSITION.' },
  { testId: 'TEST-003', category: 'UNIT', title: 'UNKNOWN Order Auto-Resend Lock', expectedResult: 'UNKNOWN state strictly blocks retry submission until reconciliation.' },
  { testId: 'TEST-004', category: 'UNIT', title: 'CANCELLED Order With Prior Fill Handling', expectedResult: 'CANCELLED order with partial fills triggers reconciliation before final closure.' },
  { testId: 'TEST-005', category: 'UNIT', title: 'Decimal BUY Slippage Equation (FillPrice - ReferenceAsk)', expectedResult: 'Exact Decimal arithmetic returns positive adverse slippage.' },
  { testId: 'TEST-006', category: 'UNIT', title: 'Decimal SELL Slippage Equation (ReferenceBid - FillPrice)', expectedResult: 'Exact Decimal arithmetic returns positive adverse slippage.' },
  { testId: 'TEST-007', category: 'UNIT', title: 'Decimal Spread & Weighted Average Fill Price', expectedResult: 'Spread = Ask - Bid and Sum(P*V)/Sum(V) computed without float drift.' },
  { testId: 'TEST-008', category: 'UNIT', title: 'Contract Spec Completeness & Zero Assumed Numbers Guard', expectedResult: 'Incomplete/unverified XAUUSD spec blocked from passing verification gate.' },
  { testId: 'TEST-009', category: 'UNIT', title: 'Volume Step, Min & Max Lot Validation', expectedResult: 'Invalid lot size (e.g. 0.015 on 0.01 step) rejected deterministically.' },
  { testId: 'TEST-010', category: 'UNIT', title: 'Missing Required Stop Loss Triggers Critical Incident & HALT_REQUESTED', expectedResult: 'Missing actual SL creates CRITICAL incident and requests HALT without auto-inserting SL.' },
  { testId: 'TEST-011', category: 'UNIT', title: 'SL/TP Silent Modification Detection', expectedResult: 'Difference between Requested and Actual SL/TP flagged and audited.' },
  { testId: 'TEST-012', category: 'UNIT', title: 'Multi-Fill Partial Execution Ledger & Remaining Volume', expectedResult: 'Exact Remaining Volume = Requested - Confirmed Filled; remainder not assumed cancelled.' },
  { testId: 'TEST-013', category: 'UNIT', title: 'Out-of-Order Execution Fill Arrival Handling', expectedResult: 'Ledger sorts and reconciles total filled volume regardless of event arrival order.' },
  { testId: 'TEST-014', category: 'UNIT', title: 'Cancel After Partial Fill State Handling', expectedResult: 'Status transitions cleanly and flags partial filled quantity in reconciliation.' },
  { testId: 'TEST-015', category: 'UNIT', title: '5-Way Position & Account Reconciliation (MATCHED vs MISMATCHED)', expectedResult: 'Mismatched position volume yields MISMATCHED + execution incident.' },
  { testId: 'TEST-016', category: 'UNIT', title: 'Account State Consistency Check (Equity & Free Margin & Currency)', expectedResult: 'Currency or equity mismatch flagged cleanly without fabricating corrections.' },
  { testId: 'TEST-017', category: 'UNIT', title: 'Execution Cost Aggregation (Spread + Slippage + Commission + Swap)', expectedResult: 'Exact Decimal total cost attributed in verified account currency.' },
  { testId: 'TEST-018', category: 'UNIT', title: 'Rejected Order Root-Cause Analyzer', expectedResult: 'Classifies broker rejection code and records structured rejection analytics.' },
  { testId: 'TEST-019', category: 'INTEGRATION', title: 'Concurrent Duplicate Order Idempotency Protection', expectedResult: 'Parallel requests with identical TASK_ID/IDEMPOTENCY_KEY create exactly 1 order.' },
  { testId: 'TEST-020', category: 'INTEGRATION', title: 'Broker Acknowledgment Timeout & Missing ACK Escalation', expectedResult: 'Missing ACK past SLA transitions order to UNKNOWN/RECONCILIATION_REQUIRED.' },
  { testId: 'TEST-021', category: 'INTEGRATION', title: 'MT5 Demo Adapter Disabled Until Real Bridge Verified', expectedResult: 'DEMO mode blocked when MT5_BRIDGE_URL is absent or unverified.' },
  { testId: 'TEST-022', category: 'INTEGRATION', title: 'Paper Broker Adapter Independence from External Broker', expectedResult: 'PAPER mode runs purely on paper ledger without external calls.' },
  { testId: 'TEST-023', category: 'INTEGRATION', title: 'REAL TRADING Hard Block Across API & Adapters', expectedResult: 'HTTP 403 ERR_REAL_TRADING_FORBIDDEN returned on real trade attempt.' },
  { testId: 'TEST-024', category: 'SECURITY', title: 'Unauthenticated API Request Rejection (401)', expectedResult: 'Unauthenticated /api/v1/emp013/* calls rejected with HTTP 401.' },
  { testId: 'TEST-025', category: 'SECURITY', title: 'Unauthorized HALT Override & Self-Resume Block (403)', expectedResult: 'Requester/Monitor blocked from self-approving HALT resume without Auditor/CEO.' },
  { testId: 'TEST-026', category: 'SECURITY', title: 'Read-Only Viewer & Non-Test-Engineer Test Tampering Block', expectedResult: 'Viewer cannot run or modify test results (403).' },
  { testId: 'TEST-027', category: 'SECURITY', title: 'Append-Only Evidence Registry Tampering Prevention', expectedResult: 'SQLite UPDATE/DELETE triggers abort evidence modification with error.' },
  { testId: 'TEST-028', category: 'ADVERSARIAL', title: 'Duplicate Broker Execution Event Replay Blocked', expectedResult: 'Duplicate EXECUTION_ID ignored idempotently without double-counting fills.' },
  { testId: 'TEST-029', category: 'ADVERSARIAL', title: 'Conflicting Broker Order Status vs Open Position Alert', expectedResult: 'Conflict triggers MISMATCHED and blocks VERIFIED.' },
  { testId: 'TEST-030', category: 'ADVERSARIAL', title: 'Forged / Untrusted Broker Status & Stale Price Rejection', expectedResult: 'Unsigned or stale broker payload flagged as untrusted and quarantined.' },
  { testId: 'TEST-031', category: 'ADVERSARIAL', title: 'Prompt/SQL Injection Payload Sanitization in External Fields', expectedResult: 'Injection strings neutralized safely via Zod + parameterized SQL.' },
  { testId: 'TEST-032', category: 'ADVERSARIAL', title: 'HMAC Bridge Signature & Replay Attack Nonce Defense', expectedResult: 'Replayed nonce or bad HMAC signature rejected with 401/403.' },
  { testId: 'TEST-033', category: 'RECOVERY', title: 'Broker Disconnect Recovery Requires Mandatory Reconciliation', expectedResult: 'Reconnect alone leaves RECONCILIATION_PENDING until 5-way sync passes.' },
  { testId: 'TEST-034', category: 'RECOVERY', title: 'Out-of-Order Event Replay Consistency', expectedResult: 'Replaying missed events yields identical deterministic ledger state.' },
  { testId: 'TEST-035', category: 'RECOVERY', title: 'HALT_FAILED Honest External Gateway Reporting & DB Backup Integrity', expectedResult: 'Unconfirmed external HALT reports HALT_FAILED truthfully; backup hash matches.' },
];
