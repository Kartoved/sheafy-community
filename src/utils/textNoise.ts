// Text-mode noise shared by ScrambleText and the seed-setup key frame — the
// landing page's motif, where text resolving out of noise stands for decryption.

export const NOISE = '░▒▓01/\\|<>=+*#:.';

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export function noiseOf(text: string, seed = 0, tick = 0): string {
  return Array.from(text)
    .map((c, i) => (c === ' ' ? ' ' : NOISE[Math.floor(hash(i * 1.31 + seed * 17 + tick * 7.13) * NOISE.length)]))
    .join('');
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** Frame of a scramble at progress p ∈ [0,1]: each char flips from noise to itself at its own moment. */
export function scrambleFrame(text: string, p: number, seed: number, tick: number): string {
  return Array.from(text)
    .map((c, i) => {
      if (c === ' ') return ' ';
      const h = hash(i * 3.7 + seed * 31) * 0.8;
      return p >= h + 0.2 ? c : NOISE[Math.floor(hash(i * 1.31 + seed * 13 + tick * 7.13) * NOISE.length)];
    })
    .join('');
}
