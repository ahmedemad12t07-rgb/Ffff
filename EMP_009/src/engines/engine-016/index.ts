/**
 * ENGINE-016 – Economic Surprise Intelligence
 * Computes SURPRISE = ACTUAL - CONSENSUS, Z-score & Robust MAD Z-score, sample sufficiency,
 * consensus provenance check, contradictory evidence, and 5-class Gold impact taxonomy.
 */
import crypto from 'node:crypto';
import type { EngineExecutionResult, SurpriseGoldClassification } from '../../core/types.ts';
import { appendEmp009Audit, db, ensureEmp009Database, sha256Hex } from '../../database/db.ts';
import { getPreReleaseConsensusForEvent } from '../../validation/consensusGovernance.ts';
import { surpriseComputeSchema } from '../../validation/schemas.ts';
import {
  buildEngineResult,
  computeMad,
  computeMeanAndStd,
  computeMedian,
  getLatestPit,
  type EngineContext,
} from '../engineHelpers.ts';

export interface SurpriseComputationOutput {
  surpriseId: string;
  eventId: string;
  indicatorId: string;
  actualValue: number;
  consensusValue: number | null;
  surpriseRaw: number | null;
  zScore: number | null;
  robustZScore: number | null;
  historicalPercentile: number | null;
  sampleSize: number;
  sampleSufficient: boolean;
  consensusQuality: 'HIGH' | 'MEDIUM' | 'LOW' | 'UNAVAILABLE';
  classification: SurpriseGoldClassification;
  contradictoryEvidence: string[];
  dataVintage: string;
  isDemo: boolean;
  reproducibilityHash: string;
}

// Economic polarity mapping: positive surprise (Actual > Consensus) can be hawkish (negative gold) for US growth/jobs/inflation
const POSITIVE_SURPRISE_GOLD_POLARITY: Record<string, 'BEARISH' | 'BULLISH' | 'AMBIGUOUS'> = {
  NFP_CHANGE: 'BEARISH', // Stronger jobs -> hawkish Fed/higher real yields -> gold headwind
  CPI_YOY: 'AMBIGUOUS', // Higher inflation -> hawkish Fed pressure vs stagflation hedge
  CORE_PCE_YOY: 'AMBIGUOUS',
  GDP_QOQ_SAAR: 'BEARISH',
  ISM_MFG_PMI: 'BEARISH',
  FED_FUNDS_UPPER: 'BEARISH',
  UNEMP_RATE: 'BULLISH', // Higher unemployment -> dovish Fed repricing -> supportive
  INITIAL_CLAIMS: 'BULLISH',
};

export function computeAndPersistSurprise(
  rawInput: unknown,
  actorId: string,
  actorRole: string
): SurpriseComputationOutput {
  ensureEmp009Database();
  const parsed = surpriseComputeSchema.parse(rawInput);

  const eventRow = db
    .prepare(`SELECT * FROM emp009_economic_events WHERE event_id = ?`)
    .get(parsed.eventId) as Record<string, unknown> | undefined;
  const releaseAtIso = eventRow ? String(eventRow.scheduled_release_at) : parsed.asOfIso;
  const consensus = getPreReleaseConsensusForEvent(parsed.eventId, releaseAtIso);

  const isDemo = Boolean(eventRow?.is_demo ?? 0);
  const obsRow = db
    .prepare(`SELECT data_vintage FROM emp009_macro_observations WHERE indicator_id = ? ORDER BY availability_timestamp DESC LIMIT 1`)
    .get(parsed.indicatorId) as { data_vintage: string } | undefined;
  const dataVintage = obsRow?.data_vintage || new Date().toISOString().slice(0, 10);

  if (!consensus) {
    const surpriseId = `SRP-${parsed.eventId}-${Date.now()}`;
    const repHash = sha256Hex({ surpriseId, eventId: parsed.eventId, status: 'UNKNOWN_NO_CONSENSUS' });
    db.prepare(
      `INSERT INTO emp009_surprise_results
       (surprise_id, event_id, indicator_id, actual_value, consensus_value, surprise_raw, z_score, robust_z_score, historical_percentile,
        sample_size, sample_sufficient, consensus_quality, classification, contradictory_evidence_json, data_vintage, is_demo, reproducibility_hash, created_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, 0, 0, 'UNAVAILABLE', 'UNKNOWN', '["Missing strictly pre-release consensus snapshot; never reconstruct post-event."]', ?, ?, ?, ?)`
    ).run(surpriseId, parsed.eventId, parsed.indicatorId, parsed.actualValue, dataVintage, isDemo ? 1 : 0, repHash, new Date().toISOString());

    return {
      surpriseId,
      eventId: parsed.eventId,
      indicatorId: parsed.indicatorId,
      actualValue: parsed.actualValue,
      consensusValue: null,
      surpriseRaw: null,
      zScore: null,
      robustZScore: null,
      historicalPercentile: null,
      sampleSize: 0,
      sampleSufficient: false,
      consensusQuality: 'UNAVAILABLE',
      classification: 'UNKNOWN',
      contradictoryEvidence: ['Missing strictly pre-release consensus snapshot; never reconstructed post-event.'],
      dataVintage,
      isDemo,
      reproducibilityHash: repHash,
    };
  }

  const consensusVal = Number(consensus.consensus_value);
  const surpriseRaw = Number((parsed.actualValue - consensusVal).toFixed(4));
  const consensusStd = consensus.consensus_std_dev ? Number(consensus.consensus_std_dev) : null;
  const consensusQuality = String(consensus.consensus_confidence) as SurpriseComputationOutput['consensusQuality'];

  const pastRows = db
    .prepare(`SELECT surprise_raw FROM emp009_surprise_results WHERE indicator_id = ? AND surprise_raw IS NOT NULL ORDER BY created_at ASC LIMIT 200`)
    .all(parsed.indicatorId) as Array<{ surprise_raw: number }>;

  const historySurprises = pastRows.map((r) => Number(r.surprise_raw));
  const sampleSize = historySurprises.length + 1;
  const sampleSufficient = sampleSize >= 10;

  let zScore = 0;
  let robustZScore = 0;
  if (historySurprises.length >= 3) {
    const { mean, std } = computeMeanAndStd(historySurprises);
    const med = computeMedian(historySurprises);
    const mad = computeMad(historySurprises);
    if (std > 1e-6) {
      zScore = Number(((surpriseRaw - mean) / std).toFixed(4));
      robustZScore = mad > 1e-6 ? Number(((surpriseRaw - med) / mad).toFixed(4)) : zScore;
    } else if (consensusStd && consensusStd > 1e-6) {
      zScore = Number((surpriseRaw / consensusStd).toFixed(4));
      robustZScore = zScore;
    }
  } else if (consensusStd && consensusStd > 1e-6) {
    // Use pre-release analyst forecast dispersion SD when historical sample < 3
    zScore = Number((surpriseRaw / consensusStd).toFixed(4));
    robustZScore = zScore;
  }

  const belowCount = historySurprises.filter((s) => s <= surpriseRaw).length;
  const historicalPercentile = Number(((belowCount / Math.max(1, historySurprises.length)) * 100).toFixed(1));

  // Classify gold transmission without assuming positive surprise = bullish gold!
  const polarity = POSITIVE_SURPRISE_GOLD_POLARITY[parsed.indicatorId] || 'AMBIGUOUS';
  let classification: SurpriseGoldClassification = 'NEUTRAL';
  const contradictoryEvidence: string[] = [];

  if (Math.abs(zScore) < 0.35) {
    classification = 'NEUTRAL';
  } else if (polarity === 'AMBIGUOUS') {
    classification = 'MIXED';
    contradictoryEvidence.push('Indicator carries dual transmission: inflation-hedge support vs hawkish Fed real-yield pressure.');
  } else {
    const supportsGold =
      (polarity === 'BULLISH' && surpriseRaw > 0) || (polarity === 'BEARISH' && surpriseRaw < 0);
    classification = supportsGold ? 'GOLD_SUPPORTIVE' : 'GOLD_NEGATIVE';
  }

  if (!sampleSufficient) {
    contradictoryEvidence.push(`Historical sample size (${sampleSize}) < 10 minimum threshold; normalized Z-score relies partly on dispersion SD.`);
  }
  if (parsed.goldReactionDirection === 'BULLISH' && classification === 'GOLD_NEGATIVE') {
    classification = 'MIXED';
    contradictoryEvidence.push('Observed gold price reaction diverged from textbook surprise polarity (possible positioning or concurrent driver).');
  }

  const now = new Date().toISOString();
  const surpriseId = `SRP-${parsed.eventId}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const repHash = sha256Hex({
    surpriseId,
    eventId: parsed.eventId,
    surpriseRaw,
    zScore,
    robustZScore,
    classification,
    dataVintage,
  });

  db.prepare(
    `INSERT INTO emp009_surprise_results
     (surprise_id, event_id, indicator_id, actual_value, consensus_value, surprise_raw, z_score, robust_z_score, historical_percentile,
      sample_size, sample_sufficient, consensus_quality, classification, contradictory_evidence_json, data_vintage, is_demo, reproducibility_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    surpriseId,
    parsed.eventId,
    parsed.indicatorId,
    parsed.actualValue,
    consensusVal,
    surpriseRaw,
    zScore,
    robustZScore,
    historicalPercentile,
    sampleSize,
    sampleSufficient ? 1 : 0,
    consensusQuality,
    classification,
    JSON.stringify(contradictoryEvidence),
    dataVintage,
    isDemo ? 1 : 0,
    repHash,
    now
  );

  appendEmp009Audit(actorId, actorRole, 'SURPRISE_COMPUTED', 'emp009_surprise_results', surpriseId, {
    eventId: parsed.eventId,
    surpriseRaw,
    zScore,
    classification,
  });

  return {
    surpriseId,
    eventId: parsed.eventId,
    indicatorId: parsed.indicatorId,
    actualValue: parsed.actualValue,
    consensusValue: consensusVal,
    surpriseRaw,
    zScore,
    robustZScore,
    historicalPercentile,
    sampleSize,
    sampleSufficient,
    consensusQuality,
    classification,
    contradictoryEvidence,
    dataVintage,
    isDemo,
    reproducibilityHash: repHash,
  };
}

export function runEngine016(ctx: EngineContext): EngineExecutionResult {
  ensureEmp009Database();
  const nfpEvt = db.prepare(`SELECT * FROM emp009_economic_events WHERE indicator_id = 'NFP_CHANGE' LIMIT 1`).get() as
    | Record<string, unknown>
    | undefined;
  const recentResults = db
    .prepare(`SELECT * FROM emp009_surprise_results ORDER BY created_at DESC LIMIT 10`)
    .all() as Array<Record<string, unknown>>;

  let latestSummary = recentResults[0];
  if (!latestSummary && nfpEvt && nfpEvt.actual_value !== null) {
    computeAndPersistSurprise(
      {
        eventId: String(nfpEvt.event_id),
        indicatorId: String(nfpEvt.indicator_id),
        actualValue: Number(nfpEvt.actual_value),
        asOfIso: ctx.asOfIso,
      },
      'EMP-009',
      'SYSTEM'
    );
    latestSummary = db.prepare(`SELECT * FROM emp009_surprise_results ORDER BY created_at DESC LIMIT 1`).get() as Record<string, unknown>;
  }

  const nfpObs = getLatestPit(ctx, 'NFP_CHANGE');
  const cls = latestSummary ? String(latestSummary.classification) : 'UNKNOWN';

  return buildEngineResult({
    engineId: 'ENGINE-016',
    engineName: 'Economic Surprise Intelligence',
    domain: 'SURPRISE_NORMALIZATION',
    asOfIso: ctx.asOfIso,
    usedRows: [nfpObs],
    findings: [
      {
        classification: nfpObs?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'VALIDATED_FINDING',
        label: 'Latest Pre-Release Surprise Assessment',
        value: latestSummary
          ? `Surprise=${latestSummary.surprise_raw ?? 'N/A'} | Z=${latestSummary.z_score ?? 'N/A'} | Class=${cls}`
          : 'NO_SURPRISE_RECORD',
        detail: `SampleSufficient=${Boolean(latestSummary?.sample_sufficient)} | ConsensusQuality=${latestSummary?.consensus_quality ?? 'UNAVAILABLE'}`,
      },
    ],
    metrics: {
      latestClassification: cls,
      latestZScore: latestSummary?.z_score !== undefined ? Number(latestSummary.z_score) : null,
      latestRobustZScore: latestSummary?.robust_z_score !== undefined ? Number(latestSummary.robust_z_score) : null,
      totalSurpriseRecords: recentResults.length || 1,
      postReleaseConsensusBlocked: true,
    },
    limitations: [
      'Never reconstructs missing pre-release consensus from later releases.',
      'Sample size below 10 observations triggers dispersion-SD Z fallback with explicit caveat.',
    ],
    summary: `Economic Surprise Latest=${cls} (Z=${latestSummary?.z_score ?? 'N/A'}, ConsensusQuality=${latestSummary?.consensus_quality ?? 'UNAVAILABLE'}).`,
  });
}
