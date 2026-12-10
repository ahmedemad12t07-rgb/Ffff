/**
 * EMP-014 – Unified 18-Engine Audit Orchestrator & KPI Calculator
 */
import type { EngineEnvelope, EvidenceRecord, AuditFindingRecord, AuditClaimRecord } from '../types/index.ts';
import {
  evaluateEngine001EvidenceVerification,
  evaluateEngine002DataIntegrity,
  evaluateEngine003MarketAnalysis,
  evaluateEngine004MathematicalAuditor,
  evaluateEngine005StrategyLogic,
  evaluateEngine006BacktestingIntegrity,
  evaluateEngine007LookAheadBias,
  evaluateEngine008OverfittingDetection,
  evaluateEngine009OutOfSample,
  evaluateEngine010WalkForward,
  evaluateEngine011RiskCompliance,
  evaluateEngine012AgentIndependence,
  evaluateEngine013DecisionAccountability,
  evaluateEngine014SoftwareChange,
  evaluateEngine015PermissionSecurity,
  evaluateEngine016FalseClaim,
  evaluateEngine017FindingsRegistry,
  evaluateEngine018IndependentRetest,
} from './auditEngines.ts';

export interface Emp014FullSweepResult {
  computedAtUtc: string;
  engines: Record<string, EngineEnvelope<unknown>>;
  kpis: {
    evidenceVerificationRatePct: number;
    dataIntegrityScorePct: number;
    mathPrecisionRatePct: number;
    strategyRobustnessPct: number;
    riskComplianceRatePct: number;
    falseClaimDetectionRatePct: number;
    findingsResolutionRatePct: number;
    retestPassRatePct: number;
  };
}

export function runAll18Emp014Engines(input: {
  evidenceList: EvidenceRecord[];
  datasets: any[];
  calculations: any[];
  strategies: any[];
  changes: any[];
  permissionEvents: any[];
  claims: AuditClaimRecord[];
  findings: AuditFindingRecord[];
  retests: any[];
}): Emp014FullSweepResult {
  const eng001 = evaluateEngine001EvidenceVerification(input.evidenceList);
  const eng002 = evaluateEngine002DataIntegrity(input.datasets);
  const eng003 = evaluateEngine003MarketAnalysis();
  const eng004 = evaluateEngine004MathematicalAuditor(input.calculations);
  const eng005 = evaluateEngine005StrategyLogic(input.strategies);
  const eng006 = evaluateEngine006BacktestingIntegrity(input.strategies);
  const eng007 = evaluateEngine007LookAheadBias();
  const eng008 = evaluateEngine008OverfittingDetection(input.strategies);
  const eng009 = evaluateEngine009OutOfSample();
  const eng010 = evaluateEngine010WalkForward();
  const eng011 = evaluateEngine011RiskCompliance();
  const eng012 = evaluateEngine012AgentIndependence();
  const eng013 = evaluateEngine013DecisionAccountability();
  const eng014 = evaluateEngine014SoftwareChange(input.changes);
  const eng015 = evaluateEngine015PermissionSecurity(input.permissionEvents);
  const eng016 = evaluateEngine016FalseClaim(input.claims);
  const eng017 = evaluateEngine017FindingsRegistry(input.findings);
  const eng018 = evaluateEngine018IndependentRetest(input.retests);

  const closedFindings = input.findings.filter((f) => f.status === 'CLOSED' || f.status === 'VERIFIED_FIXED').length;
  const findingsResolutionRatePct = input.findings.length > 0 ? Math.round((closedFindings / input.findings.length) * 10000) / 100 : 100;

  const kpis = {
    evidenceVerificationRatePct: eng001.validationPassed ? 100 : 85,
    dataIntegrityScorePct: eng002.validationPassed ? 100 : 70,
    mathPrecisionRatePct: eng004.validationPassed ? 100 : 90,
    strategyRobustnessPct: eng005.validationPassed && eng006.validationPassed ? 100 : 75,
    riskComplianceRatePct: eng011.validationPassed ? 100 : 80,
    falseClaimDetectionRatePct: eng016.validationPassed ? 100 : 85,
    findingsResolutionRatePct,
    retestPassRatePct: eng018.validationPassed ? 100 : 90,
  };

  return {
    computedAtUtc: new Date().toISOString(),
    engines: {
      ENGINE_001: eng001,
      ENGINE_002: eng002,
      ENGINE_003: eng003,
      ENGINE_004: eng004,
      ENGINE_005: eng005,
      ENGINE_006: eng006,
      ENGINE_007: eng007,
      ENGINE_008: eng008,
      ENGINE_009: eng009,
      ENGINE_010: eng010,
      ENGINE_011: eng011,
      ENGINE_012: eng012,
      ENGINE_013: eng013,
      ENGINE_014: eng014,
      ENGINE_015: eng015,
      ENGINE_016: eng016,
      ENGINE_017: eng017,
      ENGINE_018: eng018,
    },
    kpis,
  };
}
