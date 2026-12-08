import crypto from 'crypto';
import { db } from '../../../server/db.ts';
import { ROUND6 } from '../quant-core/indicators/mathCore.ts';
import type { Emp004CalibrationOutput } from '../types/contracts.ts';

function sigmoid(z: number): number {
  if (z > 30) return 1 - 1e-12;
  if (z < -30) return 1e-12;
  return 1 / (1 + Math.exp(-z));
}

/** Platt Scaling: 1D logistic regression on calibration scores */
function fitPlattAndPredict(
  calScores: number[],
  calLabels: number[],
  evalScores: number[]
): number[] {
  let a = 1.0;
  let b = 0.0;
  const lr = 0.1;
  for (let iter = 0; iter < 150; iter++) {
    let gradA = 0;
    let gradB = 0;
    for (let i = 0; i < calScores.length; i++) {
      const p = sigmoid(a * calScores[i] + b);
      const diff = p - calLabels[i];
      gradA += diff * calScores[i];
      gradB += diff;
    }
    a -= (lr * gradA) / calScores.length;
    b -= (lr * gradB) / calScores.length;
  }
  return evalScores.map((s) => sigmoid(a * s + b));
}

/** Isotonic Regression via Pool Adjacent Violators Algorithm (PAVA) */
function fitIsotonicAndPredict(
  calScores: number[],
  calLabels: number[],
  evalScores: number[]
): number[] {
  const paired = calScores
    .map((s, i) => ({ s, y: calLabels[i] }))
    .sort((x, y) => x.s - y.s);

  const blocks: Array<{ sumY: number; count: number; maxS: number }> = [];
  for (const pt of paired) {
    blocks.push({ sumY: pt.y, count: 1, maxS: pt.s });
    while (blocks.length >= 2) {
      const last = blocks[blocks.length - 1];
      const prev = blocks[blocks.length - 2];
      if (prev.sumY / prev.count > last.sumY / last.count) {
        prev.sumY += last.sumY;
        prev.count += last.count;
        prev.maxS = last.maxS;
        blocks.pop();
      } else {
        break;
      }
    }
  }

  return evalScores.map((s) => {
    for (const blk of blocks) {
      if (s <= blk.maxS) return Math.min(0.999, Math.max(0.001, blk.sumY / blk.count));
    }
    const tail = blocks[blocks.length - 1];
    return Math.min(0.999, Math.max(0.001, tail.sumY / tail.count));
  });
}

export function evaluateEmp004Calibration(
  params: {
    datasetId: string;
    method?: 'PLATT_SCALING' | 'ISOTONIC_REGRESSION';
    samples?: Array<{ rawScore: number; label: 0 | 1; split: 'CALIBRATION' | 'OOS_EVAL' | 'TRAIN' }>;
    horizonDefined?: boolean;
    groundTruthDefined?: boolean;
  },
  actorId: string
): Emp004CalibrationOutput {
  const method = params.method || 'PLATT_SCALING';
  const samples = params.samples || [];
  const calSamples = samples.filter((s) => s.split === 'CALIBRATION');
  const oosSamples = samples.filter((s) => s.split === 'OOS_EVAL');
  const overlapWithTrain = samples.some((s) => s.split === 'TRAIN');

  const unmet =
    params.groundTruthDefined === false ||
    params.horizonDefined === false ||
    overlapWithTrain ||
    calSamples.length < 15 ||
    oosSamples.length < 15 ||
    samples.length < 30;

  let result: Emp004CalibrationOutput;

  if (unmet) {
    result = {
      method,
      eligible: false,
      statusText: 'INSUFFICIENT DATA – NO CALIBRATED PROBABILITY',
      sampleSize: samples.length,
      brierScore: null,
      logLoss: null,
      expectedCalibrationError: null,
      maxCalibrationError: null,
      wilsonCi95: null,
      driftDetected: false,
      reliabilityDiagramBins: [],
    };
  } else {
    const calScores = calSamples.map((s) => s.rawScore);
    const calLabels = calSamples.map((s) => s.label);
    const evalScores = oosSamples.map((s) => s.rawScore);
    const evalLabels = oosSamples.map((s) => s.label);

    const probs =
      method === 'ISOTONIC_REGRESSION'
        ? fitIsotonicAndPredict(calScores, calLabels, evalScores)
        : fitPlattAndPredict(calScores, calLabels, evalScores);

    let brier = 0;
    let logLoss = 0;
    for (let i = 0; i < probs.length; i++) {
      const p = Math.min(1 - 1e-9, Math.max(1e-9, probs[i]));
      const y = evalLabels[i];
      brier += (p - y) * (p - y);
      logLoss += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
    }
    brier /= probs.length;
    logLoss /= probs.length;

    // 5-bin reliability diagram + ECE / MCE
    const binEdges = [0, 0.2, 0.4, 0.6, 0.8, 1.01];
    const bins: Emp004CalibrationOutput['reliabilityDiagramBins'] = [];
    let ece = 0;
    let mce = 0;
    for (let b = 0; b < 5; b++) {
      const idxs = probs
        .map((p, i) => (p >= binEdges[b] && p < binEdges[b + 1] ? i : -1))
        .filter((i) => i >= 0);
      if (idxs.length === 0) continue;
      const predMean = idxs.reduce((s, i) => s + probs[i], 0) / idxs.length;
      const obsFreq = idxs.reduce((s, i) => s + evalLabels[i], 0) / idxs.length;
      const err = Math.abs(predMean - obsFreq);
      ece += (idxs.length / probs.length) * err;
      if (err > mce) mce = err;
      bins.push({
        binLabel: `${(binEdges[b] * 100).toFixed(0)}-${Math.min(100, binEdges[b + 1] * 100).toFixed(0)}%`,
        predictedMean: ROUND6(predMean),
        observedFreq: ROUND6(obsFreq),
        count: idxs.length,
      });
    }

    const posCount = evalLabels.filter((y) => y === 1).length;
    const pHat = posCount / evalLabels.length;
    const z = 1.96;
    const n = evalLabels.length;
    const denom = 1 + (z * z) / n;
    const center = (pHat + (z * z) / (2 * n)) / denom;
    const half = (z * Math.sqrt((pHat * (1 - pHat) + (z * z) / (4 * n)) / n)) / denom;

    result = {
      method,
      eligible: true,
      statusText: 'CALIBRATED_OOS_VERIFIED',
      sampleSize: samples.length,
      brierScore: ROUND6(brier),
      logLoss: ROUND6(logLoss),
      expectedCalibrationError: ROUND6(ece),
      maxCalibrationError: ROUND6(mce),
      wilsonCi95: [ROUND6(Math.max(0, center - half)), ROUND6(Math.min(1, center + half))],
      driftDetected: ece > 0.15,
      reliabilityDiagramBins: bins,
    };
  }

  const calId = `CAL4-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  db.prepare(
    `INSERT INTO emp004_calibration_records (
      calibration_id, dataset_id, method, eligible, status_text, sample_size,
      brier_score, log_loss, ece, payload_json, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    calId,
    params.datasetId,
    result.method,
    result.eligible ? 1 : 0,
    result.statusText,
    result.sampleSize,
    result.brierScore,
    result.logLoss,
    result.expectedCalibrationError,
    JSON.stringify(result),
    actorId,
    new Date().toISOString()
  );

  return result;
}
