import { useSyncExternalStore } from 'react';
import { fireConfetti } from './confetti';

// What happens on screen when a task turns «Готово».
//
// 'confetti' (default): the multicolour burst — festive on purpose.
// 'calm':               a single teal sheen across the card and a «+N XP»
//                       that rises off it. No particles, nothing that outlives
//                       the moment.
//
// Both are imperative (DOM, not React state): the card sits in the virtualizer,
// which may recycle its node before an animation driven by state would finish.

export type DoneCelebration = 'confetti' | 'calm';

const LS_KEY = 'sn_done_fx';

let value: DoneCelebration = (() => {
  try { return localStorage.getItem(LS_KEY) === 'calm' ? 'calm' : 'confetti'; }
  catch { return 'confetti'; }
})();

const subs = new Set<() => void>();

export function getDoneCelebration(): DoneCelebration { return value; }

export function setDoneCelebration(next: DoneCelebration): void {
  value = next;
  try { localStorage.setItem(LS_KEY, next); } catch { /* ignore */ }
  subs.forEach(f => f());
}

function subscribe(fn: () => void): () => void {
  subs.add(fn);
  return () => { subs.delete(fn); };
}

export function useDoneCelebration(): DoneCelebration {
  return useSyncExternalStore(subscribe, getDoneCelebration, getDoneCelebration);
}

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Celebrate a task that just turned done. `card` is the card's inner element;
 * `xp` is what the task earned (omit when RPG mode is off or there's no skill).
 */
export function celebrateDone(card: HTMLElement | null, xp?: number, style: DoneCelebration = value): void {
  if (!card || prefersReducedMotion()) return;
  const r = card.getBoundingClientRect();

  if (style === 'confetti') {
    fireConfetti(r.left + r.width / 2, r.top + r.height / 2);
    return;
  }

  // Restart the sheen if the card is celebrated twice in a row.
  card.classList.remove('sn-done-fx');
  void card.offsetWidth;
  card.classList.add('sn-done-fx');
  const clear = () => card.classList.remove('sn-done-fx');
  card.addEventListener('animationend', clear, { once: true });
  setTimeout(clear, 1200); // animationend never fires on a node that left the DOM

  if (xp && xp > 0) {
    const tag = document.createElement('div');
    tag.className = 'sn-portal-xp'; // `sn-portal-` or the extension guard hides it
    tag.textContent = `+${xp} XP`;
    tag.style.left = `${r.left + 18}px`;
    tag.style.top = `${r.bottom - 34}px`;
    document.body.appendChild(tag);
    tag.addEventListener('animationend', () => tag.remove(), { once: true });
    setTimeout(() => tag.remove(), 1600);
  }
}
