// @vitest-environment happy-dom

/**
 * Composer default-status preference (src/utils/defaultNoteStatus.ts wired into
 * src/components/TiptapEditor.tsx).
 *
 * The bugs these guard:
 *  - `status` was seeded with useState at mount, so flipping the setting in the
 *    Settings modal (which opens OVER the composer) left the chip showing the
 *    old value until a page reload.
 *  - the post-submit reset re-seeded a hardcoded 'todo', so even once the
 *    preference applied, sending a note snapped the chip back to task.
 */

import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, screen, fireEvent } from '@testing-library/react';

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
import { setDefaultNoteStatus } from '../../utils/defaultNoteStatus';

/**
 * The composer has exactly one SnSelect — the status chip — and it mirrors the
 * current value into `data-chip-value`. Read that rather than scanning page
 * text, so the assertion can't pass on the word appearing somewhere else.
 */
const statusChip = () =>
  document.querySelector('[data-chip-kind="select"]') as HTMLElement | null;

const currentStatus = () => statusChip()?.dataset.chipValue ?? null;

/** Open the chip's dropdown and pick an option by its label. */
const pickStatus = (label: string) => {
  fireEvent.click(statusChip()!);
  const menu = document.querySelector('.sn-portal-select')!;
  const option = Array.from(menu.querySelectorAll('button'))
    .find(b => b.textContent?.trim() === label)!;
  fireEvent.click(option);
};

describe('composer default status', () => {
  beforeEach(() => {
    localStorage.clear();
    setDefaultNoteStatus('todo');
  });

  it('seeds a new composer from the stored preference', () => {
    setDefaultNoteStatus('note');
    render(<TweetEditor placeholder="p" onSubmit={() => {}} />);
    expect(currentStatus()).toBe('note');
  });

  it('follows a preference change while the composer stays mounted', () => {
    render(<TweetEditor placeholder="p" onSubmit={() => {}} />);
    expect(currentStatus()).toBe('todo');

    // Settings modal flips it over the open composer — this is the reload-required bug.
    act(() => { setDefaultNoteStatus('note'); });
    expect(currentStatus()).toBe('note');
  });

  it('does not clobber a status the user picked by hand in this draft', () => {
    render(<TweetEditor placeholder="p" onSubmit={() => {}} />);

    pickStatus('Делаю');
    expect(currentStatus()).toBe('doing');

    // Preference changes underneath — the hand-picked status wins.
    act(() => { setDefaultNoteStatus('note'); });
    expect(currentStatus()).toBe('doing');
  });

  it('leaves an existing entry being edited alone', () => {
    render(
      <TweetEditor
        placeholder="p"
        onSubmit={() => {}}
        initialAst={JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] })}
        initialPropsStr={JSON.stringify({ type: 'sheaf', status: 'doing' })}
      />,
    );
    expect(currentStatus()).toBe('doing');

    act(() => { setDefaultNoteStatus('note'); });
    expect(currentStatus()).toBe('doing');
  });

  it('submits the preferred status and resets to it, not to a hardcoded todo', () => {
    // Seed text through a stored draft rather than by typing: it leaves
    // `initialAst` undefined, which is the condition for the post-submit reset
    // branch we're testing (an edit of an existing note doesn't reset).
    const key = 'sn_draft_feed-a_root';
    localStorage.setItem(key, PREFIX + JSON.stringify({
      type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'привет' }] }],
    }));
    setDefaultNoteStatus('note');

    const onSubmit = vi.fn();
    render(<TweetEditor placeholder="p" onSubmit={onSubmit} draftKey={key} buttonText="Отправить" />);
    expect(currentStatus()).toBe('note');

    fireEvent.click(screen.getByText('Отправить'));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(JSON.parse(onSubmit.mock.calls[0][1]).status).toBe('note');
    // The reset afterwards must return to the preference, not to 'todo'.
    expect(currentStatus()).toBe('note');
  });
});
