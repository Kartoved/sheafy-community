/**
 * Follow a `note://` link from rendered content.
 *
 * Both handlers used to write `navigateToNote?.(id) ?? scrollToNote?.(id)`,
 * which reads like a fallback but is not one: `navigateToNote` is async, so the
 * left side is always a Promise and `??` never evaluates the right side. It
 * happened to behave correctly, but only because of the `async` — making that
 * function synchronous would have fired navigation *and* scroll on every click.
 *
 * The two globals are registered by App.tsx (see CLAUDE.md, "Window globals"):
 * `navigateToNote` focuses the thread (or creates a missing `[[` target) and is
 * the one to prefer — it never leaves the active feed; `scrollToNote`
 * only moves within the current feed and is the fallback when navigation is
 * not mounted.
 */
export function openInternalLink(noteId: string): void {
  const w = window as any;
  const navigate = w.navigateToNote;
  if (typeof navigate === 'function') {
    // Fire-and-forget, but don't leave a rejected promise unhandled: it reads
    // the DB and can fail.
    Promise.resolve(navigate(noteId)).catch((err: unknown) => {
      console.error('navigateToNote failed', err);
    });
    return;
  }
  w.scrollToNote?.(noteId);
}
