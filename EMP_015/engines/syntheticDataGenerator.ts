/**
 * EMP-015 – Deterministic Synthetic Test Data Generator
 * Explicitly labeled `SYNTHETIC_TEST_DATA` and `isSynthetic: true`.
 * Never masquerades as real verified market data.
 */
import { TIMEFRAME_MS, type Emp015Timeframe } from '../config/constants.ts';
import type { Emp015CandleBar } from '../types/index.ts';
import { createSeededRng, round2 } from '../utils/mathAndStats.ts';

export function generateSyntheticXauusdBars(params: {
  timeframe: Emp015Timeframe;
  barCount: number;
  seed: number;
  basePrice?: number;
  endTs?: number;
}): Emp015CandleBar[] {
  const stepMs = TIMEFRAME_MS[params.timeframe];
  const barCount = Math.min(2000, Math.max(60, params.barCount));
  const endTs = params.endTs ?? Date.now() - stepMs;
  const alignedEnd = Math.floor(endTs / stepMs) * stepMs;
  const startTs = alignedEnd - (barCount - 1) * stepMs;

  const rng = createSeededRng(params.seed);
  let price = params.basePrice ?? 2650;
  const bars: Emp015CandleBar[] = [];

  for (let i = 0; i < barCount; i++) {
    const ts = startTs + i * stepMs;
    // Cycle through trending, ranging, high volatility, and spike phases for multi-regime testing
    const phase = Math.floor((i / barCount) * 5);
    let drift = 0;
    let vol = 1.6;
    if (phase === 0) {
      drift = 0.55;
      vol = 1.4;
    } else if (phase === 1) {
      drift = 0;
      vol = 0.9;
    } else if (phase === 2) {
      drift = -0.5;
      vol = 2.6;
    } else if (phase === 3) {
      drift = 0.45;
      vol = 1.8;
    } else {
      drift = Math.sin(i * 0.25) * 0.7;
      vol = 2.1;
    }

    const shock = i % 97 === 45 ? (rng() > 0.5 ? 1 : -1) * 9.5 : 0;
    const change = drift + (rng() - 0.5) * 2 * vol + shock;
    const open = round2(price);
    const close = round2(Math.max(500, open + change));
    const upperExtra = round2(Math.abs(rng() * vol * 0.8));
    const lowerExtra = round2(Math.abs(rng() * vol * 0.8));
    const high = round2(Math.max(open, close) + upperExtra);
    const low = round2(Math.max(100, Math.min(open, close) - lowerExtra));
    const volume = Math.round(120 + rng() * 900);

    bars.push({
      ts,
      open,
      high,
      low,
      close,
      volume,
      spread: 2.5,
      dataSource: `SYNTHETIC_TEST_DATA (Seed:${params.seed})`,
      dataClassification: 'SYNTHETIC_TEST_DATA',
      isSynthetic: true,
    });

    price = close;
  }

  return bars;
}
