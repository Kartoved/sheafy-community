let ctx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (ctx) return ctx;
  try {
    const Ctor = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
    return ctx;
  } catch {
    return null;
  }
}

/**
 * One brass-ish voice: two slightly detuned saws through a lowpass that opens
 * on the attack and closes as the note decays — that filter sweep is most of
 * what makes a saw read as "horn" instead of "buzz".
 */
function brassNote(c: AudioContext, out: AudioNode, freq: number, start: number, dur: number, peak: number): void {
  const filter = c.createBiquadFilter();
  filter.type = 'lowpass';
  filter.Q.value = 1.2;
  filter.frequency.setValueAtTime(freq * 1.5, start);
  filter.frequency.exponentialRampToValueAtTime(freq * 6, start + 0.04);
  filter.frequency.exponentialRampToValueAtTime(freq * 2, start + dur);

  const gain = c.createGain();
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + 0.02);
  // Hold before the decay — an exponential ramp straight from the peak makes
  // the chord sound plucked rather than held.
  gain.gain.setValueAtTime(peak, start + Math.min(0.35, dur * 0.3));
  gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  filter.connect(gain).connect(out);

  for (const detune of [-6, 6]) {
    const osc = c.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, start);
    osc.detune.setValueAtTime(detune, start);
    osc.connect(filter);
    osc.start(start);
    osc.stop(start + dur + 0.05);
  }
}

// Task complete + pomodoro work-time end: synthesized "ta-da" — a short pickup
// note, then a held major chord. Synthesized rather than sampled so there is no
// audio asset whose licence we'd have to track.
export function playDoneSound(): void {
  const c = getCtx();
  if (!c) return;
  try {
    if (c.state === 'suspended') c.resume();
    const t = c.currentTime;
    const out = c.createGain();
    out.gain.value = 0.6;
    out.connect(c.destination);

    // "ta" — G4, short.
    brassNote(c, out, 392.0, t, 0.14, 0.32);
    // "da" — C major (C5 E5 G5) over a low C4, held and fading.
    const chordAt = t + 0.16;
    for (const f of [261.63, 523.25, 659.25, 783.99]) brassNote(c, out, f, chordAt, 1.4, 0.16);
  } catch {
    // Non-critical.
  }
}

export const playWorkOvertimeSound = playDoneSound;

// Break time end: synthesized gong — low resonant strike with long decay.
export function playBreakOvertimeSound(): void {
  const c = getCtx();
  if (!c) return;
  try {
    if (c.state === 'suspended') c.resume();
    const t = c.currentTime;

    // Body: sine at 110 Hz with exponential decay (~2.5 s).
    const body = c.createOscillator();
    body.type = 'sine';
    body.frequency.setValueAtTime(110, t);
    body.frequency.exponentialRampToValueAtTime(90, t + 0.04); // pitch drop on strike
    const bodyGain = c.createGain();
    bodyGain.gain.setValueAtTime(0.0001, t);
    bodyGain.gain.exponentialRampToValueAtTime(0.55, t + 0.005);
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, t + 2.8);
    body.connect(bodyGain).connect(c.destination);
    body.start(t);
    body.stop(t + 3);

    // 2nd partial: adds metallic shimmer.
    const shimmer = c.createOscillator();
    shimmer.type = 'sine';
    shimmer.frequency.setValueAtTime(330, t);
    shimmer.frequency.exponentialRampToValueAtTime(280, t + 0.06);
    const shimmerGain = c.createGain();
    shimmerGain.gain.setValueAtTime(0.0001, t);
    shimmerGain.gain.exponentialRampToValueAtTime(0.18, t + 0.004);
    shimmerGain.gain.exponentialRampToValueAtTime(0.0001, t + 1.2);
    shimmer.connect(shimmerGain).connect(c.destination);
    shimmer.start(t);
    shimmer.stop(t + 1.5);

    // Attack transient: short noise burst.
    const bufLen = Math.floor(c.sampleRate * 0.04);
    const buf = c.createBuffer(1, bufLen, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufLen; i++) data[i] = (Math.random() * 2 - 1);
    const noise = c.createBufferSource();
    noise.buffer = buf;
    const noiseGain = c.createGain();
    noiseGain.gain.setValueAtTime(0.12, t);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
    noise.connect(noiseGain).connect(c.destination);
    noise.start(t);
  } catch {
    // Non-critical.
  }
}
