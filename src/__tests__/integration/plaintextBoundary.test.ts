// Boundary test for the load-bearing architectural invariant from THREAT_MODEL.md:
//
//   "Plaintext never hits storage."
//
// Unit tests prove `encrypt()` produces `enc2:`-prefixed (padded) output. They cannot
// prove that every caller actually invokes `encrypt()` before `db.exec()`.
// One forgotten encrypt() somewhere in App.tsx is the difference between
// E2EE and "we put it through a function and it felt secure."
//
// This test is a static linter, not a runtime DB test. It walks every
// writer site that touches an encrypted column (`notes.content`,
// `notes.properties`, `feeds.name`, `feeds.encryption_key`, `user_settings.value`)
// and verifies
// that an encryption helper is invoked in the local scope of the SQL call.
//
// False positives are possible (encrypt() far away from db.exec()), so the
// window is generous and the allowlist is explicit.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const PROJECT_ROOT = join(__dirname, '..', '..', '..');
const SRC_ROOT = join(PROJECT_ROOT, 'src');

// Files we deliberately skip:
//  - tests themselves (they mock db.exec, no plaintext at risk)
//  - sync engine (CRDT merge happens at column level via crsql primitives,
//    not by re-encrypting plaintext — payloads on the wire are already
//    ciphertext from the source device)
//  - schema.ts (DDL only, no value bindings)
const SKIP_DIRS = ['__tests__', 'sync'];
const SKIP_FILES = ['schema.ts'];

// Any of these tokens at the binding site counts as "encryption
// happened". The set deliberately includes local aliases used in App.tsx
// (`enc`, `feedEncrypt`, `tgtEnc`) so the test reflects real call patterns
// rather than forcing a renaming campaign.
const ENC_TOKENS = [
  'encrypt(',
  'encryptForFeed(',
  'feedEncrypt(',
  'tgtEnc(',
  'enc(',
  'rawEncrypt(',
];

// We look only at the SQL line and the next few lines that contain the
// binding array. Encryption must happen at the binding site itself — not
// "somewhere in the function". A 30-line window would happily pass test
// code that defines `enc` near the top and then writes plaintext.
const WINDOW_AFTER = 5;

// SQL patterns that write to encrypted columns. Each entry says:
//   pattern   — regex that flags the writer site
//   columns   — which encrypted columns this statement touches (informational)
//
// `INSERT (OR IGNORE|OR REPLACE)? INTO` — the conflict clause must not hide a
// writer. A bare `INSERT\s+INTO` used to miss five sites, an import path among them.
const WRITER_PATTERNS: Array<{ pattern: RegExp; description: string }> = [
  { pattern: /INSERT\s+(?:OR\s+\w+\s+)?INTO\s+notes\b[^`]*\bcontent\b/i,    description: 'INSERT INTO notes (...content...)' },
  { pattern: /INSERT\s+(?:OR\s+\w+\s+)?INTO\s+notes\b[^`]*\bproperties\b/i, description: 'INSERT INTO notes (...properties...)' },
  { pattern: /UPDATE\s+notes\s+SET[^`]*\bcontent\s*=/i,     description: 'UPDATE notes SET content = ...' },
  { pattern: /UPDATE\s+notes\s+SET[^`]*\bproperties\s*=/i,  description: 'UPDATE notes SET properties = ...' },
  { pattern: /INSERT\s+(?:OR\s+\w+\s+)?INTO\s+feeds\b[^`]*\bname\b/i,       description: 'INSERT INTO feeds (...name...)' },
  { pattern: /INSERT\s+(?:OR\s+\w+\s+)?INTO\s+feeds\b[^`]*\bencryption_key\b/i, description: 'INSERT INTO feeds (...encryption_key...)' },
  { pattern: /UPDATE\s+feeds\s+SET[^`]*\bname\s*=/i,        description: 'UPDATE feeds SET name = ...' },
  { pattern: /UPDATE\s+feeds\s+SET[^`]*\bencryption_key\s*=/i, description: 'UPDATE feeds SET encryption_key = ...' },
  // Synced settings: nickname, login streaks, the AI provider key.
  { pattern: /INSERT\s+(?:OR\s+\w+\s+)?INTO\s+user_settings\b/i,  description: 'INSERT INTO user_settings' },
  { pattern: /UPDATE\s+user_settings\s+SET[^`]*\bvalue\s*=/i,     description: 'UPDATE user_settings SET value = ...' },
];

// Known-safe sites that pass the pattern but legitimately don't encrypt locally
// (e.g., the value being written is a hardcoded empty string, or already-encrypted
// payload from invite import). Document each carefully — these are the audit log.
//
// Keyed by file AND a fragment of the binding site, never by file alone: a
// whole-file entry would silently excuse every writer added there later.
const ALLOWLIST: Array<{ file: string; site: string; reason: string }> = [
  {
    file: 'src/hooks/useFeedActions.ts',
    site: '[n.id, n.parent_id, n.author_id, n.content,',
    reason: 'Invite snapshot rows arrive as FEK ciphertext from the sender and are '
      + 'stored as-is (see sharing/importSanitize.ts). Gated by SHARING_ENABLED.',
  },
  {
    file: 'src/db/noteDeletion.ts',
    site: '[encContent, encProps, id]',
    reason: 'Undo of a delete writes back the ciphertext deleteBranches read from '
      + 'these same rows moments earlier — never plaintext, kept in memory only.',
  },
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const rel = relative(SRC_ROOT, full).replace(/\\/g, '/');
    if (SKIP_DIRS.some(d => rel.split('/').includes(d))) continue;
    if (SKIP_FILES.includes(entry)) continue;
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

interface Hit {
  file: string;
  line: number;
  description: string;
  context: string;
  lookback: string;
}

function findWriterSites(): Hit[] {
  const hits: Hit[] = [];
  for (const file of walk(SRC_ROOT)) {
    const src = readFileSync(file, 'utf8');
    const lines = src.split('\n');
    for (let i = 0; i < lines.length; i++) {
      for (const { pattern, description } of WRITER_PATTERNS) {
        if (pattern.test(lines[i])) {
          // Two-zone capture:
          //   bindingSite — SQL line + a few lines (the actual ?-bindings)
          //   lookback    — ~50 lines before, to find local `const encX = encrypt(...)`
          // Encryption helper must appear at the binding site itself, OR
          // an "encX"-style identifier must appear in the binding site AND
          // be defined via encryption helper in the lookback zone.
          const bindFrom = i;
          const bindTo = Math.min(lines.length, i + WINDOW_AFTER + 1);
          const lookFrom = Math.max(0, i - 50);
          hits.push({
            file: relative(PROJECT_ROOT, file).replace(/\\/g, '/'),
            line: i + 1,
            description,
            context: lines.slice(bindFrom, bindTo).join('\n'),
            lookback: lines.slice(lookFrom, bindFrom).join('\n'),
          });
        }
      }
    }
  }
  return hits;
}

function contextMentionsEncryption(ctx: string): boolean {
  return ENC_TOKENS.some(tok => ctx.includes(tok));
}

// Match identifiers like `encContent`, `encProps`, `enc1`, `encryptedX` —
// names that imply the value has already been through encryption.
const ENC_VAR_RE = /\benc[A-Z_0-9]\w*/;

function hitPasses(hit: Hit): boolean {
  // Path 1: encryption call appears right at the binding site.
  if (contextMentionsEncryption(hit.context)) return true;

  // Path 2: binding site references an `encX` identifier AND that identifier
  // is initialized via an encryption helper somewhere in the lookback zone.
  const varMatch = hit.context.match(ENC_VAR_RE);
  if (varMatch) {
    const varName = varMatch[0];
    const initRe = new RegExp(`\\b${varName}\\s*=\\s*[^;]*(${ENC_TOKENS.map(t => t.replace(/[()]/g, '\\$&')).join('|')})`);
    if (initRe.test(hit.lookback) || initRe.test(hit.context)) return true;
  }
  return false;
}

describe('THREAT_MODEL invariant: plaintext never hits storage', () => {
  const hits = findWriterSites();

  it('finds at least the writer sites we know exist', () => {
    // Sanity: if this drops to zero, the regex broke and the test gives
    // false confidence. We currently have well over a dozen writer sites.
    expect(hits.length).toBeGreaterThanOrEqual(10);
  });

  it('every writer site touching encrypted columns invokes an encryption helper locally', () => {
    const violations: string[] = [];

    for (const hit of hits) {
      const allow = ALLOWLIST.find(a => a.file === hit.file && hit.context.includes(a.site));
      if (allow) continue;
      if (hitPasses(hit)) continue;
      violations.push(
        `\n  ${hit.file}:${hit.line}  (${hit.description})\n` +
        `  No encryption helper found at binding site (SQL + ${WINDOW_AFTER} lines).\n` +
        `  Context:\n${hit.context.split('\n').map(l => '    | ' + l).join('\n')}`
      );
    }

    if (violations.length > 0) {
      throw new Error(
        `Found ${violations.length} writer site(s) without local encryption:\n` +
        violations.join('\n') +
        `\n\nIf this is intentional (e.g., writing already-encrypted invite payload), ` +
        `add the file to ALLOWLIST with a justification.`
      );
    }
  });

  it('all writer sites are in expected files (no surprise writers)', () => {
    // Pin the set of files that may write to encrypted columns. If a new
    // file appears here, someone added a writer — they should justify it
    // and update this list. New writer files require a security review.
    const KNOWN_WRITER_FILES = new Set([
      'src/App.tsx',
      'src/components/Feed.tsx',
      'src/components/KanbanView.tsx',
      'src/components/NoteCard.tsx',
      'src/components/NoteModal.tsx',
      'src/components/TiptapEditor.tsx',
      'src/db/noteDeletion.ts',
      'src/dev/stressTools.ts',
      'src/ai/aiSettings.ts',
      'src/hooks/useBackupActions.ts',
      'src/hooks/useExportImport.ts',
      'src/hooks/useFeedActions.ts',
      'src/hooks/useNoteWriters.ts',
      'src/hooks/useOneTimeMigrations.ts',
      'src/hooks/useStreak.ts',
    ]);

    const actualFiles = new Set(hits.map(h => h.file));
    const surprises = [...actualFiles].filter(f => !KNOWN_WRITER_FILES.has(f));

    if (surprises.length > 0) {
      throw new Error(
        `New writer file(s) found: ${surprises.join(', ')}\n` +
        `If intentional, add to KNOWN_WRITER_FILES and document the new writer.`
      );
    }
  });
});
