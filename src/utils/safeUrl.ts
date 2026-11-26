// Normalize an `<a href="...">` value coming out of TipTap or any user-typed
// source. Two failure modes we defend against:
//
// 1. Schemeless href (e.g. user typed `example.com`). Browsers treat that as
//    a relative path and the SPA stays on the same page — symptom is "click
//    does nothing, console silent". Add `https://` when no scheme is present.
//
// 2. Dangerous schemes (`javascript:`, `data:`, `vbscript:`) — XSS surface.
//    Strip them by returning '#' so the link visibly does nothing.
//
// `note://` (our internal backlink scheme) is treated as safe and passed
// through. Empty / non-string input collapses to '#'.

const SAFE_SCHEME_RE = /^(https?|ftp|mailto|tel|note):/i;
const DANGEROUS_SCHEME_RE = /^\s*(javascript|data|vbscript|file):/i;

export function safeHref(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) return '#';
  const trimmed = raw.trim();
  if (DANGEROUS_SCHEME_RE.test(trimmed)) return '#';
  if (SAFE_SCHEME_RE.test(trimmed)) return trimmed;
  // Has a scheme but not one we recognize → reject (covers exotic schemes
  // like `chrome://`). A real scheme is a short token without dots before
  // the `:` — so we exclude inputs like `sub.domain.com:8080` (host:port).
  if (/^[a-z][a-z0-9+-]*:/i.test(trimmed)) return '#';
  // No scheme at all → assume https://.
  return 'https://' + trimmed;
}

/**
 * Href for an attachment's download link. Only same-origin object URLs and
 * plain web URLs are allowed through; everything else collapses to '#', so a
 * hostile attachment node cannot turn a download button into script execution.
 */
export function safeAttachmentHref(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) return '#';
  const trimmed = raw.trim();
  return /^(https?:|blob:)/i.test(trimmed) ? trimmed : '#';
}
