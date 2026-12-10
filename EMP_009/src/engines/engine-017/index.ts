/**
 * ENGINE-017 – Quantitative Macro Regime Intelligence
 * Multi-factor regime model across 7 standardized pillars:
 * inflation, growth, employment, real yield, policy expectations, US dollar, financial conditions.
 * Outputs: REGIME_CLASSIFIED | MIXED_REGIME | UNKNOWN_REGIME | REGIME_TRANSITION | LOW_CONFIDENCE.
 */
import crypto from 'node:crypto';
import { EMP009_IDENTITY, type EngineExecutionResult, type MacroRegimeState } from '../../core/types.ts';
import { appendEmp009Audit, db, ensureEmp009Database, sha256Hex } from '../../database/db.ts';
import { regimeComputeSchema } from '../../validation/schemas.ts';
import { buildEngineResult, getLatestPit, type EngineContext } from '../engineHelpers.ts';

export interface RegimeComputationOutput {
  regimeId: string;
  asOfIso: string;
  modelVersion: string;
  regimeState: MacroRegimeState;
  macroRegimeLabel: string;
  confidence: number;
  standardizedFeatures: Record<string, number | null>;
  weights: Record<string, number>;
  sensitivityDelta: number;
  contradictions: string[];
  transitionDetected: boolean;
  approvalStatus: 'UNREVIEWED' | 'PENDING_AUDIT' | 'APPROVED' | 'REJECTED';
  reproducibilityHash: string;
  isDemo: boolean;
}

const DEFAULT_WEIGHTS = {
  inflation: 0.16,
  growth: 0.15,
  employment: 0.15,
  realYield: 0.2,
  policyExpectations: 0.14,
  usd: 0.12,
  financialConditions: 0.08,
};

function clampScore(v: number): number {
  return Math.max(-3, Math.min(3, Number(v.toFixed(3))));
}

export function computeAndPersistMacroRegime(
  rawInput: unknown,
  ctx: EngineContext,
  actorId: string,
  actorRole: string
): RegimeComputationOutput {
  ensureEmp009Database();
  const parsed = regimeComputeSchema.parse(rawInput ?? {});
  const weights = parsed.weights || DEFAULT_WEIGHTS;
  const modelVersion = parsed.modelVersion || EMP009_IDENTITY.modelVersion;

  const cpi = getLatestPit(ctx, 'CPI_YOY');
  const ism = getLatestPit(ctx, 'ISM_MFG_PMI');
  const nfp = getLatestPit(ctx, 'NFP_CHANGE');
  const tips = getLatestPit(ctx, 'TIPS_10Y_REAL');
  const fed = getLatestPit(ctx, 'FED_FUNDS_UPPER');
  const us2y = getLatestPit(ctx, 'US2Y_NOMINAL');
  const dxy = getLatestPit(ctx, 'DXY_INDEX');
  const nfci = getLatestPit(ctx, 'NFCI_STRESS');

  const usedRows = [cpi, ism, nfp, tips, fed, us2y, dxy, nfci];
  const isDemo = usedRows.some((r) => r?.isDemo);

  // Standardized feature Z-approximations around institutional neutral baselines (+ = Gold supportive macro tilt)
  const fInflation = cpi ? clampScore((cpi.effectiveValueAtAsOf - 2.3) / 0.8) : null; // Higher inflation pressure
  const fGrowth = ism ? clampScore((50.5 - ism.effectiveValueAtAsOf) / 3.0) : null; // Negative growth = positive gold support
  const fEmployment = nfp ? clampScore((165 - nfp.effectiveValueAtAsOf) / 45) : null; // Cooling payrolls = positive support
  const fRealYield = tips ? clampScore((1.85 - tips.effectiveValueAtAsOf) / 0.45) : null; // Lower real yields = supportive
  const fPolicyExp = fed && us2y ? clampScore((fed.effectiveValueAtAsOf - us2y.effectiveValueAtAsOf) / 0.4) : null; // Priced cuts = supportive
  const fUsd = dxy ? clampScore((104.0 - dxy.effectiveValueAtAsOf) / 2.2) : null; // Softer USD = supportive
  const fFci = nfci ? clampScore((nfci.effectiveValueAtAsOf + 0.25) / 0.4) : null; // Tighter stress = safe haven tilt

  const featureMap: Record<string, number | null> = {
    inflation: fInflation,
    growth: fGrowth,
    employment: fEmployment,
    realYield: fRealYield,
    policyExpectations: fPolicyExp,
    usd: fUsd,
    financialConditions: fFci,
  };

  const validPairs = Object.entries(featureMap).filter(([, val]) => val !== null) as Array<[string, number]>;
  const availableCount = validPairs.length;

  let weightedSum = 0;
  let totalWeightUsed = 0;
  for (const [k, val] of validPairs) {
    const w = weights[k as keyof typeof weights] ?? 0;
    weightedSum += w * val;
    totalWeightUsed += w;
  }
  const compositeScore = totalWeightUsed > 0 ? weightedSum / totalWeightUsed : 0;

  // Sensitivity check: +/-15% perturbation on dominant weight (realYield)
  const perturbedScore =
    totalWeightUsed > 0 && fRealYield !== null
      ? (weightedSum + 0.15 * weights.realYield * fRealYield) / (totalWeightUsed + 0.15 * weights.realYield)
      : compositeScore;
  const sensitivityDelta = Number(Math.abs(perturbedScore - compositeScore).toFixed(4));

  const positives = validPairs.filter(([, v]) => v > 0.2).length;
  const negatives = validPairs.filter(([, v]) => v < -0.2).length;
  const contradictions: string[] = [];
  if (positives > 0 && negatives > 0) {
    contradictions.push(`Divergent pillars detected: ${positives} gold-supportive factors vs ${negatives} headwind factors.`);
  }

  // Determine transition vs prior historical regime
  const prevRow = db
    .prepare(`SELECT macro_regime_label FROM emp009_regime_records ORDER BY created_at DESC LIMIT 1`)
    .get() as { macro_regime_label: string } | undefined;

  let macroRegimeLabel = 'BALANCED_NEUTRAL_MACRO';
  if (availableCount < 4) {
    macroRegimeLabel = 'INSUFFICIENT_DATA';
  } else if ((fInflation ?? 0) > 0.4 && (fGrowth ?? 0) > 0.3) {
    macroRegimeLabel = 'STAGFLATIONARY_EASING_SUPPORT';
  } else if (compositeScore > 0.35) {
    macroRegimeLabel = 'DISINFLATION_EASING_GOLD_TAILWIND';
  } else if (compositeScore < -0.35) {
    macroRegimeLabel = 'HAWKISH_TIGHTENING_GOLD_HEADWIND';
  }

  const transitionDetected = Boolean(prevRow && prevRow.macro_regime_label !== macroRegimeLabel);

  let regimeState: MacroRegimeState = 'REGIME_CLASSIFIED';
  const confidence = Number(Math.min(0.92, Math.max(0.25, (availableCount / 7) * 0.72 + Math.min(0.2, Math.abs(compositeScore) * 0.15))).toFixed(3));

  if (availableCount < 4) {
    regimeState = 'UNKNOWN_REGIME';
  } else if (transitionDetected) {
    regimeState = 'REGIME_TRANSITION';
  } else if (positives >= 2 && negatives >= 2) {
    regimeState = 'MIXED_REGIME';
  } else if (confidence < 0.55 || sensitivityDelta > 0.18) {
    regimeState = 'LOW_CONFIDENCE';
  }

  const now = new Date().toISOString();
  const regimeId = `REG009-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const reproducibilityHash = sha256Hex({
    regimeId,
    asOfIso: ctx.asOfIso,
    modelVersion,
    featureMap,
    weights,
    regimeState,
    macroRegimeLabel,
  });

  db.prepare(
    `INSERT INTO emp009_regime_records
     (regime_id, as_of_iso, model_version, regime_state, macro_regime_label, confidence, standardized_features_json, weights_json,
      sensitivity_json, contradictions_json, transition_detected, approval_status, owner_id, is_demo, reproducibility_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNREVIEWED', ?, ?, ?, ?, ?)`
  ).run(
    regimeId,
    ctx.asOfIso,
    modelVersion,
    regimeState,
    macroRegimeLabel,
    confidence,
    JSON.stringify(featureMap),
    JSON.stringify(weights),
    JSON.stringify({ perturbedRealYieldDelta: sensitivityDelta }),
    JSON.stringify(contradictions),
    transitionDetected ? 1 : 0,
    actorId,
    isDemo ? 1 : 0,
    reproducibilityHash,
    now,
    now
  );

  appendEmp009Audit(actorId, actorRole, 'MACRO_REGIME_COMPUTED', 'emp009_regime_records', regimeId, {
    regimeState,
    macroRegimeLabel,
    modelVersion,
  });

  return {
    regimeId,
    asOfIso: ctx.asOfIso,
    modelVersion,
    regimeState,
    macroRegimeLabel,
    confidence,
    standardizedFeatures: featureMap,
    weights,
    sensitivityDelta,
    contradictions,
    transitionDetected,
    approvalStatus: 'UNREVIEWED',
    reproducibilityHash,
    isDemo,
  };
}

export function runEngine017(ctx: EngineContext): EngineExecutionResult {
  const res = computeAndPersistMacroRegime({ asOfIso: ctx.asOfIso }, ctx, 'EMP-009', 'SYSTEM');
  return buildEngineResult({
    engineId: 'ENGINE-017',
    engineName: 'Quantitative Macro Regime Intelligence',
    domain: 'QUANT_MACRO_REGIME',
    asOfIso: ctx.asOfIso,
    usedRows: [getLatestPit(ctx, 'TIPS_10Y_REAL'), getLatestPit(ctx, 'CPI_YOY'), getLatestPit(ctx, 'DXY_INDEX')],
    findings: [
      {
        classification: res.isDemo ? 'UNCONFIRMED_INFORMATION' : 'VALIDATED_FINDING',
        label: `Macro Regime (${res.regimeState})`,
        value: `${res.macroRegimeLabel} (Confidence=${(res.confidence * 100).toFixed(1)}%)`,
        detail: `Model=${res.modelVersion} | Sensitivity Δ=${res.sensitivityDelta} | Transition=${res.transitionDetected}`,
      },
    ],
    metrics: {
      regimeState: res.regimeState,
      macroRegimeLabel: res.macroRegimeLabel,
      confidence: res.confidence,
      sensitivityDelta: res.sensitivityDelta,
      transitionDetected: res.transitionDetected,
      modelVersion: res.modelVersion,
    },
    limitations: [
      'Retroactive reclassification is disabled; parameter changes require a new modelVersion and independent auditor review.',
    ],
    summary: `Quantitative Regime=${res.regimeState} / ${res.macroRegimeLabel} (Confidence=${res.confidence}, Sensitivity Δ=${res.sensitivityDelta}).`,
  });
}
