// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fireConfetti = vi.fn();
vi.mock('../../utils/confetti', () => ({ fireConfetti: (...a: unknown[]) => fireConfetti(...a) }));

import { markFresh, takeFresh } from '../../utils/freshNotes';
import { celebrateDone, setDoneCelebration, getDoneCelebration } from '../../utils/doneCelebration';

describe('fresh notes — animate a just-created шиф once, never on remount', () => {
  it('answers true exactly once per mark', () => {
    markFresh('n1');
    expect(takeFresh('n1')).toBe(true);
    expect(takeFresh('n1')).toBe(false);   // the virtualizer remounted it
    expect(takeFresh('never-marked')).toBe(false);
  });

  it('expires marks nobody consumed', () => {
    vi.useFakeTimers();
    markFresh('n2');
    vi.advanceTimersByTime(5000);
    expect(takeFresh('n2')).toBe(false);
    vi.useRealTimers();
  });
});

describe('celebrateDone', () => {
  let card: HTMLElement;
  beforeEach(() => {
    fireConfetti.mockClear();
    document.body.innerHTML = '';
    card = document.createElement('div');
    document.body.appendChild(card);
  });

  it('defaults to confetti and remembers the choice', () => {
    expect(getDoneCelebration()).toBe('confetti');
    celebrateDone(card, 10);
    expect(fireConfetti).toHaveBeenCalledOnce();
    setDoneCelebration('calm');
    expect(getDoneCelebration()).toBe('calm');
    expect(localStorage.getItem('sn_done_fx')).toBe('calm');
    setDoneCelebration('confetti');
  });

  it('calm: a sheen on the card and a «+XP» tag the extension guard lets through', () => {
    celebrateDone(card, 24, 'calm');
    expect(fireConfetti).not.toHaveBeenCalled();
    expect(card.classList.contains('sn-done-fx')).toBe(true);
    const tag = document.querySelector('.sn-portal-xp');
    expect(tag?.textContent).toBe('+24 XP');
  });

  it('calm without XP shows no tag', () => {
    celebrateDone(card, undefined, 'calm');
    expect(document.querySelector('.sn-portal-xp')).toBeNull();
  });

  it('does nothing when the system asks for reduced motion', () => {
    const mm = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} })) as any;
    celebrateDone(card, 10, 'confetti');
    celebrateDone(card, 10, 'calm');
    expect(fireConfetti).not.toHaveBeenCalled();
    expect(card.classList.contains('sn-done-fx')).toBe(false);
    window.matchMedia = mm;
  });
});
