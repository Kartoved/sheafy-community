export interface CardRect { x: number; y: number; width: number; height: number }

export function cardsOverlap(a: CardRect, b: CardRect, gap = 18): boolean {
  return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap
    && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
}
