let sharedCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedCtx) {
    sharedCtx = new AudioCtx();
  }
  if (sharedCtx.state === 'suspended') {
    void sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

/** Deep calm palace resonance for the 4-second golden gate opening */
export function playGateOpeningSound(muted: boolean): void {
  if (muted) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(0.11, now + 0.9);
    master.gain.exponentialRampToValueAtTime(0.055, now + 2.4);
    master.gain.exponentialRampToValueAtTime(0.0001, now + 4.1);
    master.connect(ctx.destination);

    const lowFilter = ctx.createBiquadFilter();
    lowFilter.type = 'lowpass';
    lowFilter.frequency.setValueAtTime(220, now);
    lowFilter.frequency.exponentialRampToValueAtTime(920, now + 2.1);
    lowFilter.frequency.exponentialRampToValueAtTime(340, now + 4.0);
    lowFilter.connect(master);

    const freqs = [73.42, 110.0, 146.83];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f * 0.985, now);
      osc.frequency.exponentialRampToValueAtTime(f, now + 1.4);
      g.gain.setValueAtTime(idx === 0 ? 0.55 : idx === 1 ? 0.28 : 0.14, now);
      osc.connect(g);
      g.connect(lowFilter);
      osc.start(now);
      osc.stop(now + 4.2);
    });

    const chime = ctx.createOscillator();
    const chimeGain = ctx.createGain();
    chime.type = 'sine';
    chime.frequency.setValueAtTime(587.33, now + 1.7);
    chimeGain.gain.setValueAtTime(0.0001, now + 1.7);
    chimeGain.gain.exponentialRampToValueAtTime(0.045, now + 1.85);
    chimeGain.gain.exponentialRampToValueAtTime(0.0001, now + 3.6);
    chime.connect(chimeGain);
    chimeGain.connect(ctx.destination);
    chime.start(now + 1.7);
    chime.stop(now + 3.7);
  } catch {
    // Audio playback can be blocked prior to gesture; fail silently
  }
}

/** Soft metallic gold chime when selecting a mind or sealing a decision */
export function playMindSelectSound(muted: boolean, isHighTier = false): void {
  if (muted) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isHighTier ? 440 : 523.25, now);
    osc.frequency.exponentialRampToValueAtTime(isHighTier ? 659.25 : 622.25, now + 0.08);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.032, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.45);
  } catch {
    // Ignore audio errors
  }
}

/** Calm low warning pulse for red alert or emergency kill-switch confirmation */
export function playAlertPulseSound(muted: boolean): void {
  if (muted) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(146.83, now);
    osc.frequency.linearRampToValueAtTime(110.0, now + 0.35);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.06, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.48);
  } catch {
    // Ignore audio errors
  }
}

/** Dramatic low resonant boom + golden harmonic ring when the CEO seals a decision */
export function playDecisionSlamSound(muted: boolean): void {
  if (muted) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(130, now);
    sub.frequency.exponentialRampToValueAtTime(36, now + 0.55);
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.exponentialRampToValueAtTime(0.22, now + 0.02);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.9);
    sub.connect(subGain);
    subGain.connect(ctx.destination);
    sub.start(now);
    sub.stop(now + 0.95);

    const ring = ctx.createOscillator();
    const ringGain = ctx.createGain();
    ring.type = 'triangle';
    ring.frequency.setValueAtTime(293.66, now);
    ring.frequency.exponentialRampToValueAtTime(220, now + 1.1);
    ringGain.gain.setValueAtTime(0.0001, now);
    ringGain.gain.exponentialRampToValueAtTime(0.06, now + 0.03);
    ringGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.3);
    ring.connect(ringGain);
    ringGain.connect(ctx.destination);
    ring.start(now);
    ring.stop(now + 1.35);
  } catch {
    // Ignore audio errors
  }
}

/** Slow-motion aura burst shimmer */
export function playAuraBurstSound(muted: boolean): void {
  if (muted) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(660, now + 0.38);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.055, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.85);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.9);
  } catch {
    // Ignore audio errors
  }
}
