import { describe, it, expect } from 'vitest';
import { safeHref , safeAttachmentHref } from '../../utils/safeUrl';

describe('safeHref — scheme normalization', () => {
  it('passes http / https through unchanged', () => {
    expect(safeHref('http://example.com')).toBe('http://example.com');
    expect(safeHref('https://example.com/path?q=1#frag')).toBe('https://example.com/path?q=1#frag');
  });

  it('adds https:// to schemeless input (the main bug — fixes silent click)', () => {
    expect(safeHref('example.com')).toBe('https://example.com');
    expect(safeHref('www.example.com/path')).toBe('https://www.example.com/path');
    expect(safeHref('sub.domain.com:8080/foo')).toBe('https://sub.domain.com:8080/foo');
  });

  it('passes our internal note:// scheme through', () => {
    expect(safeHref('note://abc123')).toBe('note://abc123');
  });

  it('passes mailto: and tel: through', () => {
    expect(safeHref('mailto:user@example.com')).toBe('mailto:user@example.com');
    expect(safeHref('tel:+1234567890')).toBe('tel:+1234567890');
  });

  it('passes ftp: through (legacy but legitimate)', () => {
    expect(safeHref('ftp://files.example.com')).toBe('ftp://files.example.com');
  });
});

describe('safeHref — XSS defense', () => {
  it('rejects javascript: (the classic XSS vector)', () => {
    expect(safeHref('javascript:alert(1)')).toBe('#');
    expect(safeHref('JAVASCRIPT:alert(1)')).toBe('#');
    expect(safeHref(' javascript:alert(1)')).toBe('#');
  });

  it('rejects data: URIs (could exfiltrate or execute)', () => {
    expect(safeHref('data:text/html,<script>alert(1)</script>')).toBe('#');
  });

  it('rejects vbscript: and file:', () => {
    expect(safeHref('vbscript:msgbox(1)')).toBe('#');
    expect(safeHref('file:///etc/passwd')).toBe('#');
  });

  it('rejects exotic schemes we do not explicitly allow', () => {
    // `foo:bar` looks like a scheme but isn't one we trust. Drop rather
    // than blindly prepending https:// (which would turn it into a valid
    // URL pointing at an unintended host).
    expect(safeHref('chrome://settings')).toBe('#');
    expect(safeHref('app:something')).toBe('#');
  });
});

describe('safeHref — edge cases', () => {
  it('collapses empty / null / non-string to #', () => {
    expect(safeHref('')).toBe('#');
    expect(safeHref(null)).toBe('#');
    expect(safeHref(undefined)).toBe('#');
    expect(safeHref(42)).toBe('#');
    expect(safeHref({})).toBe('#');
  });

  it('trims whitespace before processing', () => {
    expect(safeHref('  https://example.com  ')).toBe('https://example.com');
    expect(safeHref('  example.com  ')).toBe('https://example.com');
  });
});

describe('safeAttachmentHref', () => {
  // A note in a shared feed is authored by someone else, so its attachment
  // nodes are untrusted. This href sits on a download button the reader clicks.
  it('allows the blob: URL an attachment actually resolves to', () => {
    expect(safeAttachmentHref('blob:https://app.example/abc-123')).toBe('blob:https://app.example/abc-123');
  });

  it('allows plain web URLs', () => {
    expect(safeAttachmentHref('https://example.com/a.pdf')).toBe('https://example.com/a.pdf');
  });

  it('refuses javascript: — the click-to-XSS case', () => {
    expect(safeAttachmentHref('javascript:alert(document.cookie)')).toBe('#');
    expect(safeAttachmentHref('  JavaScript:alert(1)')).toBe('#');
  });

  it('refuses data: and file:', () => {
    expect(safeAttachmentHref('data:text/html,<script>alert(1)</script>')).toBe('#');
    expect(safeAttachmentHref('file:///etc/passwd')).toBe('#');
  });

  it('refuses anything schemeless rather than guessing', () => {
    // Unlike a user-typed link, an attachment href is machine-generated; a
    // schemeless value means something is wrong, not that https was meant.
    expect(safeAttachmentHref('example.com/a.pdf')).toBe('#');
  });

  it('collapses empty and non-string input', () => {
    expect(safeAttachmentHref('')).toBe('#');
    expect(safeAttachmentHref(null)).toBe('#');
    expect(safeAttachmentHref(undefined)).toBe('#');
  });
});
