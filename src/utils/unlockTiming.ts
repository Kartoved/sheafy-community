let keysReadyAt: number | undefined;

export function recordPasswordUnlock(start: number): void {
  keysReadyAt = performance.now();
  performance.measure('sheafy.unlock.password-to-keys', { start, end: keysReadyAt });
}

export function recordUnlockedFeedReady(): void {
  if (keysReadyAt === undefined) return;
  performance.measure('sheafy.unlock.keys-to-feed', { start: keysReadyAt });
  keysReadyAt = undefined;
}
