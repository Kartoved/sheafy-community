// @vitest-environment happy-dom

/**
 * Composer draft autosave (src/components/TiptapEditor.tsx + utils/draftKey.ts).
 *
 * The bug these guard: autosave is gated entirely on the `draftKey` prop, and
 * the mobile composer — the full-screen one behind the FAB, which is the ONLY
 * composer phones ever see, since the inline one is hidden by
 * `.mobile-editor-hide` — was constructed without one. Drafts silently never
 * saved on mobile.
 */

import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, screen, fireEvent, waitFor } from '@testing-library/react';
import { draftKeyFor, editDraftKeyFor } from '../../utils/draftKey';

// Crypto: a legible reversible stand-in. Real cipher behaviour is covered by
// the crypto suite; here it only has to round-trip so restore can be observed.
const PREFIX = 'enc-test:';
vi.mock('../../crypto/CryptoContext', () => ({
  useCrypto: () => ({
    encrypt: (s: string) => PREFIX + s,
    decrypt: (s: string) => (s.startsWith(PREFIX) ? s.slice(PREFIX.length) : s),
    encryptForFeed: (s: string) => PREFIX + s,
  }),
}));

vi.mock('../../db/DBContext', () => ({
  useDB: () => ({
    exec: vi.fn().mockResolvedValue(undefined),
    execA: vi.fn().mockResolvedValue([]),
    execO: vi.fn().mockResolvedValue([]),
  }),
}));

import { TweetEditor } from '../../components/TiptapEditor';

const docWith = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const storeDraft = (key: string, text: string) =>
  localStorage.setItem(key, PREFIX + JSON.stringify(docWith(text)));

/** An edit draft records the note revision it branched from. */
const storeEditDraft = (key: string, text: string, base: number) =>
  localStorage.setItem(key, PREFIX + JSON.stringify({ doc: docWith(text), base }));

const editorText = () => document.querySelector('.ProseMirror')?.textContent ?? '';

describe('draftKeyFor', () => {
  it('gives one slot per feed + thread', () => {
    expect(draftKeyFor('feed-a', null)).toBe('sn_draft_feed-a_root');
    expect(draftKeyFor('feed-a', 'note-1')).toBe('sn_draft_feed-a_note-1');
    expect(draftKeyFor('feed-b', null)).not.toBe(draftKeyFor('feed-a', null));
  });

  it('is stable, so a draft started in one composer reopens in another', () => {
    // The inline composer, its expand button, the hotkey and the mobile FAB all
    // compose into the same context — they must resolve to the same slot.
    expect(draftKeyFor('feed-a', 'note-1')).toBe(draftKeyFor('feed-a', 'note-1'));
  });

  it('handles a missing feed without colliding with a real feed id', () => {
    expect(draftKeyFor(null, null)).toBe('sn_draft_none_root');
  });
});

describe('TweetEditor draft restore', () => {
  beforeEach(() => { localStorage.clear(); });

  it('seeds the editor from the stored draft when given a draftKey', () => {
    const key = draftKeyFor('feed-a', null);
    storeDraft(key, 'недописанная мысль');

    render(<TweetEditor placeholder="p" onSubmit={() => {}} draftKey={key} />);

    expect(editorText()).toContain('недописанная мысль');
  });

  it('ignores the stored draft without a draftKey — the shape that broke mobile', () => {
    // Same storage, same context; the only difference is the missing prop.
    storeDraft(draftKeyFor('feed-a', null), 'недописанная мысль');

    render(<TweetEditor placeholder="p" onSubmit={() => {}} />);

    expect(editorText()).not.toContain('недописанная мысль');
  });

  it('prefers explicit initialAst over a stored draft (editing an existing note)', () => {
    const key = draftKeyFor('feed-a', 'note-1');
    storeDraft(key, 'посторонний черновик');

    render(
      <TweetEditor
        placeholder="p"
        onSubmit={() => {}}
        draftKey={key}
        initialAst={JSON.stringify(docWith('текст самой заметки'))}
      />,
    );

    expect(editorText()).toContain('текст самой заметки');
    expect(editorText()).not.toContain('посторонний черновик');
  });

  it('starts empty when the slot holds junk rather than throwing', () => {
    const key = draftKeyFor('feed-a', null);
    localStorage.setItem(key, 'not-decryptable');

    expect(() =>
      render(<TweetEditor placeholder="p" onSubmit={() => {}} draftKey={key} />),
    ).not.toThrow();
  });
});

describe('TweetEditor draft lifetime', () => {
  beforeEach(() => { localStorage.clear(); });

  it('leaves an untouched draft in place when the composer closes', () => {
    // Closing the full-screen composer unmounts it. The flush on unmount must
    // not disturb a draft the user never edited this time round.
    const key = draftKeyFor('feed-a', null);
    storeDraft(key, 'сохранённое');
    const stored = localStorage.getItem(key);

    const view = render(<TweetEditor placeholder="p" onSubmit={() => {}} draftKey={key} />);
    act(() => { view.unmount(); });

    expect(localStorage.getItem(key)).toBe(stored);
  });

  it('survives the page being hidden without touching an unedited draft', () => {
    const key = draftKeyFor('feed-a', null);
    storeDraft(key, 'сохранённое');
    const stored = localStorage.getItem(key);

    render(<TweetEditor placeholder="p" onSubmit={() => {}} draftKey={key} />);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });

    expect(localStorage.getItem(key)).toBe(stored);
  });
});

describe('TweetEditor edit drafts', () => {
  const NOTE_ID = 'note-1';
  const key = editDraftKeyFor(NOTE_ID);
  const saved = JSON.stringify(docWith('текст самой заметки'));

  beforeEach(() => { localStorage.clear(); });

  const renderEdit = (base: number) =>
    render(
      <TweetEditor
        placeholder="p"
        onSubmit={() => {}}
        initialAst={saved}
        draftKey={key}
        draftBase={base}
      />,
    );

  it('restores the unsaved edit instead of the note it branched from', () => {
    // Closing an edit without saving used to discard it outright.
    storeEditDraft(key, 'недописанная правка', 100);

    renderEdit(100);

    expect(editorText()).toContain('недописанная правка');
    expect(editorText()).not.toContain('текст самой заметки');
  });

  it('announces the recovery rather than silently showing other text', () => {
    storeEditDraft(key, 'недописанная правка', 100);
    renderEdit(100);
    expect(screen.getByRole('status')).toHaveTextContent('Восстановлен несохранённый черновик');
  });

  it('shows no banner when there is nothing to recover', () => {
    renderEdit(100);
    expect(screen.queryByRole('status')).toBeNull();
    expect(editorText()).toContain('текст самой заметки');
  });

  it('returns to the saved text on demand and forgets the draft', async () => {
    storeEditDraft(key, 'недописанная правка', 100);
    renderEdit(100);

    fireEvent.click(screen.getByRole('button', { name: 'Вернуть исходный текст' }));

    await waitFor(() => expect(editorText()).toContain('текст самой заметки'));
    expect(editorText()).not.toContain('недописанная правка');
    expect(localStorage.getItem(key)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('drops a draft whose note has since changed on another device', () => {
    // Branched from revision 100, but the note is now at 200 — restoring would
    // silently revert whatever arrived over sync.
    storeEditDraft(key, 'устаревшая правка', 100);

    renderEdit(200);

    expect(editorText()).toContain('текст самой заметки');
    expect(editorText()).not.toContain('устаревшая правка');
    expect(localStorage.getItem(key)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps edit drafts of different notes apart', () => {
    expect(editDraftKeyFor('note-1')).not.toBe(editDraftKeyFor('note-2'));
    expect(editDraftKeyFor('note-1')).not.toBe(draftKeyFor('feed-a', 'note-1'));
  });

  it('leaves the composer seeding rule alone — initialAst still wins there', () => {
    // No draftBase means this is a composer, where an expanded draft is handed
    // in through initialAst and must not be overridden by a lagging autosave.
    const composerKey = draftKeyFor('feed-a', null);
    storeDraft(composerKey, 'отставший автосейв');

    render(
      <TweetEditor
        placeholder="p"
        onSubmit={() => {}}
        initialAst={JSON.stringify(docWith('только что набранное'))}
        draftKey={composerKey}
      />,
    );

    expect(editorText()).toContain('только что набранное');
  });
});

describe('attachment creation is off', () => {
  it('renders no attach button', async () => {
    // Creating an attachment today writes an unencrypted file to OPFS that no
    // other device can ever see — sync carries the note's `attachment://`
    // reference but not the bytes. Off until file sync ships.
    const { ATTACHMENTS_ENABLED } = await import('../../featureFlags');
    expect(ATTACHMENTS_ENABLED).toBe(false);

    render(<TweetEditor placeholder="p" onSubmit={() => {}} />);
    expect(screen.queryByTitle('Прикрепить файл / изображение / видео')).toBeNull();
  });

  it('renders no file input for a click-through to reach', () => {
    const { container } = render(<TweetEditor placeholder="p" onSubmit={() => {}} />);
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });
});
