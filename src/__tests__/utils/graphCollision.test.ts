import { describe, expect, it } from 'vitest';
import { cardsOverlap } from '../../graph/collision';

describe('graph card collision guard', () => {
  const center = { x: 0, y: 0, width: 360, height: 380 };
  it('rejects a card dragged over the center or completely inside another card', () => {
    expect(cardsOverlap(center, { x: 100, y: 100, width: 320, height: 220 })).toBe(true);
    expect(cardsOverlap(center, { x: 20, y: 20, width: 100, height: 100 })).toBe(true);
  });
  it('preserves a visible gap and allows movement around a card', () => {
    expect(cardsOverlap(center, { x: 370, y: 0, width: 320, height: 220 })).toBe(true);
    expect(cardsOverlap(center, { x: 394, y: 0, width: 320, height: 220 })).toBe(false);
    expect(cardsOverlap(center, { x: 0, y: 414, width: 320, height: 220 })).toBe(false);
  });
});
