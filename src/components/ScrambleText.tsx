import React, { useEffect, useRef, useState } from 'react';
import { noiseOf, prefersReducedMotion, scrambleFrame } from '../utils/textNoise';

// Text that resolves out of noise — the same text-mode motif as the landing
// page, where it stands for decryption. Purely visual: the real string is
// always in the DOM for screen readers (visually hidden), and copy/select
// paths must read from state, never from what this renders mid-animation.
// prefers-reduced-motion skips straight to the final text.

const srOnly: React.CSSProperties = {
  position: 'absolute', width: 1, height: 1, padding: 0, margin: -1,
  overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0,
};

interface Props {
  text: string;
  /** Animation starts when this turns true; until then the text shows as static noise. */
  active?: boolean;
  delay?: number;     // ms
  duration?: number;  // ms
  /** 'scramble' resolves out of noise; 'type' types left to right. */
  mode?: 'scramble' | 'type';
  seed?: number;
  className?: string;
  style?: React.CSSProperties;
}

export default function ScrambleText({
  text, active = true, delay = 0, duration = 700, mode = 'scramble', seed = 0, className, style,
}: Props) {
  const reduce = prefersReducedMotion();
  const idle = mode === 'type' ? '' : noiseOf(text, seed);
  // Only the running animation lives in state; idle / reduced-motion frames are derived.
  const [anim, setAnim] = useState<{ key: string; shown: string } | null>(null);
  const runKey = `${text}|${delay}|${duration}|${mode}|${seed}`;
  const raf = useRef(0);

  useEffect(() => {
    if (!active || reduce) return;
    let start = 0;
    const step = (now: number) => {
      if (!start) start = now;
      const p = Math.min(1, Math.max(0, (now - start - delay) / duration));
      const tick = Math.floor(now / 70);
      const shown = mode === 'type'
        ? Array.from(text).slice(0, Math.round(Array.from(text).length * p)).join('')
        : p >= 1 ? text : scrambleFrame(text, p, seed, tick);
      setAnim({ key: runKey, shown });
      if (p < 1) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [text, active, delay, duration, mode, seed, reduce, runKey]);

  const shown = !active ? idle : reduce ? text : anim?.key === runKey ? anim.shown : idle;

  return (
    <span className={className} style={style}>
      <span style={srOnly}>{active ? text : ''}</span>
      <span aria-hidden="true">
        {shown}
        {/* type mode: the untyped rest keeps its space, so the block never reflows */}
        {mode === 'type' && <span style={{ visibility: 'hidden' }}>{text.slice(shown.length)}</span>}
      </span>
    </span>
  );
}
