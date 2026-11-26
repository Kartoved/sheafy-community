// @vitest-environment happy-dom

/**
 * NoteCard UI tests
 *
 * NoteCard is a pure-presentational component — it receives all data and
 * callbacks as props. Heavy internal dependencies (TiptapRender, TweetEditor)
 * are stubbed so tests focus on structure and behaviour, not editor internals.
 */

import '@testing-library/jest-dom';
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, afterEach } from 'vitest';

// ── Module mocks (must be at top level, hoisted by vitest) ─────────────

// TiptapRender re-renders exactly when NoteCard does, so counting it is how we
// observe NoteCard's own render count from outside (a wrapper component can't:
// NoteCard's internal state changes don't propagate up to it).
const counters = vi.hoisted(() => ({ tiptapRenders: 0 }));

vi.mock('../../editor/TiptapViewer', () => ({
  TiptapRender: ({ astString }: { astString: string }) => {
    counters.tiptapRenders++;
    return <div data-testid="tiptap-render">{astString}</div>;
  },
}));

vi.mock('../../components/TiptapEditor', () => ({
  TweetEditor: ({ placeholder, buttonText, onCancel, onSubmit, initialPropsStr }: any) => (
    <div data-testid="tweet-editor" data-initial-props={initialPropsStr}>
      <span data-testid="editor-placeholder">{placeholder}</span>
      <button onClick={() => onSubmit?.('{}', '{}')}>{buttonText}</button>
      <button onClick={() => onCancel?.()}>Cancel</button>
    </div>
  ),
}));

vi.mock('../../crypto/CryptoContext', () => ({
  useCrypto: () => ({
    nickname: 'you',
    encrypt: (s: string) => s,
    decrypt: (s: string) => s,
    encryptForFeed: (s: string) => s,
    decryptForFeed: (s: string) => s,
  }),
}));

afterEach(() => cleanup());

// ── Component under test ───────────────────────────────────────────────
import { NoteCard } from '../../components/NoteCard';

// ── Helpers ────────────────────────────────────────────────────────────
const identity = (s: string) => s;

function makeNote(overrides: Partial<ReturnType<typeof defaultNote>> = {}) {
  return { ...defaultNote(), ...overrides };
}

function defaultNote() {
  return {
    id: 'note-1',
    parent_id: null,
    author_id: 'local-user',
    content: JSON.stringify({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello world' }] }],
    }),
    properties: '{}',
    created_at: new Date('2024-06-15T09:30:00Z').getTime(),
    sort_key: 'a',
    depth: 0,
    feed_id: null,
    is_deleted: 0,
    view_mode: 'normal',
    updated_at: 0,
  };
}

function makeVirtualItem(index = 0) {
  return { key: `vi-${index}`, index, start: index * 100, size: 100 };
}

const makeVirtualizer = () => ({ measureElement: vi.fn(), scrollToIndex: vi.fn() });

function makeMockDb() {
  return { exec: vi.fn().mockResolvedValue(undefined), execA: vi.fn().mockResolvedValue([]) };
}

function defaultProps(overrides = {}) {
  return {
    note: makeNote(),
    virtualItem: makeVirtualItem(),
    virtualizer: makeVirtualizer(),
    indent: 0,
    isReplying: false,
    editingNoteId: null,
    draggedId: null,
    dragOverInfo: null,
    onNoteClick: vi.fn(),
    openContextMenu: vi.fn(),
    onDragStart: vi.fn(),
    onDragOver: vi.fn(),
    onDragLeave: vi.fn(),
    onDrop: vi.fn(),
    onDragEnd: vi.fn(),
    onCancelEdit: vi.fn(),
    onSubmitEdit: vi.fn(),
    onCancelReply: vi.fn(),
    onSubmitReply: vi.fn(),
    onExpandNote: vi.fn(),
    encrypt: identity,
    decrypt: identity,
    db: makeMockDb(),
    ...overrides,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────

describe('NoteCard — basic render', () => {
  it('renders a timestamp', () => {
    render(<NoteCard {...defaultProps()} />);
    // The time should appear somewhere (exact format is locale-dependent)
    const timeEls = document.querySelectorAll('[style*="font-mono"]');
    expect(timeEls.length).toBeGreaterThan(0);
  });

  it('renders note content via TiptapRender', () => {
    render(<NoteCard {...defaultProps()} />);
    expect(screen.getByTestId('tiptap-render')).toBeInTheDocument();
  });

  it('passes the content string to TiptapRender', () => {
    const content = JSON.stringify({ type: 'doc', content: [] });
    const props = defaultProps({ note: makeNote({ content }) });
    render(<NoteCard {...props} />);
    expect(screen.getByTestId('tiptap-render').textContent).toBe(content);
  });
});

describe('NoteCard — props row (status / date chips)', () => {
  // Status chip always renders — `note` is just a status, not a separate kind.
  // See CLAUDE.md "Note classification" and the sn_status_migration_v1 migration.
  it('always shows the status chip, defaulting to "note" for legacy/empty props', () => {
    const { container } = render(<NoteCard {...defaultProps()} />);
    // Status chip is now a custom SnSelect trigger (button), not a native <select>.
    const trigger = container.querySelector('[data-chip-kind="select"]');
    expect(trigger).toBeInTheDocument();
    expect(trigger).toHaveAttribute('data-chip-value', 'note');
  });

  it('shows status chip with the stored status when properties contain a non-"note" status', () => {
    const props = defaultProps({
      note: makeNote({ properties: JSON.stringify({ status: 'todo' }) }),
    });
    const { container } = render(<NoteCard {...props} />);
    const trigger = container.querySelector('[data-chip-kind="select"]');
    expect(trigger).toBeInTheDocument();
    expect(trigger).toHaveAttribute('data-chip-value', 'todo');
  });

  it('shows DateChip (button) when properties contain a date', () => {
    const props = defaultProps({
      note: makeNote({ properties: JSON.stringify({ status: 'todo', date: '2024-12-31' }) }),
    });
    render(<NoteCard {...props} />);
    expect(screen.getByText('31 дек 24')).toBeInTheDocument();
  });

  it('does NOT show date chip when status flips back to "note" (task chips hide)', async () => {
    const { rerender } = render(
      <NoteCard {...defaultProps({ note: makeNote({ properties: JSON.stringify({ status: 'todo', date: '2024-12-31' }) }) })} />
    );
    expect(screen.getByText('31 дек 24')).toBeInTheDocument();

    rerender(
      <NoteCard {...defaultProps({ note: makeNote({ properties: '{}' }) })} />
    );
    await waitFor(() => {
      expect(screen.queryByText('31 дек 24')).not.toBeInTheDocument();
    });
  });
});

describe('NoteCard — status chip interaction', () => {
  it('calls db.exec when status changes via PropChip', async () => {
    const db = makeMockDb();
    const props = defaultProps({
      note: makeNote({ properties: JSON.stringify({ status: 'todo' }) }),
      db,
    });
    const { container } = render(<NoteCard {...props} />);

    // Open the SnSelect dropdown (portal), then pick the "doing" option.
    const trigger = container.querySelector('[data-chip-kind="select"]') as HTMLElement;
    await userEvent.click(trigger);
    const doingOption = await screen.findByText('Делаю');
    await userEvent.click(doingOption);

    await waitFor(() => {
      expect(db.exec).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE notes SET properties'),
        expect.any(Array)
      );
    });
  });
});

describe('NoteCard — «Оценка» chip', () => {
  const task = (props: object) => makeNote({ properties: JSON.stringify({ status: 'todo', ...props }) });
  const savedProps = (db: any) => {
    const call = db.exec.mock.calls.find((c: any[]) => String(c[0]).includes('UPDATE notes SET properties'));
    return JSON.parse(call[1][0]);
  };

  it('stays hidden on a task with no estimate and no sessions', () => {
    const { container } = render(<NoteCard {...defaultProps({ note: task({}) })} />);
    expect(container.querySelector('[data-chip-kind="estimate"]')).toBeNull();
  });

  it('shows sessions done out of the estimate', () => {
    const { container } = render(<NoteCard {...defaultProps({ note: task({ estimate: 4 }), pomodoroSessions: 2 })} />);
    expect(container.querySelector('[data-chip-kind="estimate"]')).toHaveTextContent('2/4');
  });

  it('shows sessions alone when nothing was estimated', () => {
    const { container } = render(<NoteCard {...defaultProps({ note: task({}), pomodoroSessions: 3 })} />);
    expect(container.querySelector('[data-chip-kind="estimate"]')).toHaveTextContent('3');
  });

  it('is hidden on a plain note even with sessions under it', () => {
    const { container } = render(<NoteCard {...defaultProps({ note: makeNote({ properties: JSON.stringify({ status: 'note' }) }), pomodoroSessions: 2 })} />);
    expect(container.querySelector('[data-chip-kind="estimate"]')).toBeNull();
  });

  it('saves a new estimate, and clearing the field removes it', async () => {
    const db = makeMockDb();
    const { container } = render(<NoteCard {...defaultProps({ note: task({ estimate: 4 }), db })} />);

    fireEvent.click(container.querySelector('[data-chip-kind="estimate"]')!);
    const input = container.querySelector('[data-chip-kind="estimate-input"]') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '6' } });
    fireEvent.blur(input);
    await waitFor(() => expect(savedProps(db).estimate).toBe(6));

    db.exec.mockClear();
    fireEvent.click(container.querySelector('[data-chip-kind="estimate"]')!);
    const again = container.querySelector('[data-chip-kind="estimate-input"]') as HTMLInputElement;
    fireEvent.change(again, { target: { value: '' } });
    fireEvent.blur(again);
    await waitFor(() => expect(db.exec).toHaveBeenCalled());
    expect('estimate' in savedProps(db)).toBe(false);
  });
});

describe('NoteCard — click interactions', () => {
  // Author header was the click surface; hidden until collab mode ships.
  it.skip('calls onNoteClick with note id when header area is clicked', () => {
    const onNoteClick = vi.fn();
    render(<NoteCard {...defaultProps({ onNoteClick })} />);

    // The clickable header row contains the author label
    fireEvent.click(screen.getByText('you'));
    expect(onNoteClick).toHaveBeenCalledWith('note-1');
  });

  it('calls openContextMenu when right-clicking the card body', () => {
    const openContextMenu = vi.fn();
    render(<NoteCard {...defaultProps({ openContextMenu })} />);

    // React uses event delegation — fire contextMenu on the content node;
    // it bubbles up to the onContextMenu handler wrapping the card body.
    fireEvent.contextMenu(screen.getByTestId('tiptap-render'));

    expect(openContextMenu).toHaveBeenCalled();
  });
});

describe('NoteCard — edit mode', () => {
  it('shows TweetEditor with edit placeholder when editingNoteId matches', () => {
    const props = defaultProps({ editingNoteId: 'note-1' });
    render(<NoteCard {...props} />);

    expect(screen.getByTestId('tweet-editor')).toBeInTheDocument();
    expect(screen.getByTestId('editor-placeholder').textContent).toBe('Редактировать...');
  });

  it('hides TiptapRender when in edit mode', () => {
    const props = defaultProps({ editingNoteId: 'note-1' });
    render(<NoteCard {...props} />);
    expect(screen.queryByTestId('tiptap-render')).not.toBeInTheDocument();
  });

  it('calls onCancelEdit when editor cancel is clicked', () => {
    const onCancelEdit = vi.fn();
    const props = defaultProps({ editingNoteId: 'note-1', onCancelEdit });
    render(<NoteCard {...props} />);

    fireEvent.click(screen.getByText('Cancel'));
    expect(onCancelEdit).toHaveBeenCalled();
  });

  it('calls onSubmitEdit with note id when editor submit is clicked', () => {
    const onSubmitEdit = vi.fn();
    const props = defaultProps({ editingNoteId: 'note-1', onSubmitEdit });
    render(<NoteCard {...props} />);

    fireEvent.click(screen.getByText('Сохранить'));
    expect(onSubmitEdit).toHaveBeenCalledWith('note-1', '{}', '{}');
  });
});

describe('NoteCard — reply mode', () => {
  it('shows reply TweetEditor when isReplying is true', () => {
    const props = defaultProps({ isReplying: true });
    render(<NoteCard {...props} />);

    expect(screen.getByTestId('tweet-editor')).toBeInTheDocument();
    expect(screen.getByTestId('editor-placeholder').textContent).toBe('Напиши ответ...');
  });

  it('calls onSubmitReply with note id when reply is submitted', () => {
    const onSubmitReply = vi.fn();
    const props = defaultProps({ isReplying: true, onSubmitReply });
    render(<NoteCard {...props} />);

    fireEvent.click(screen.getByText('Отправить'));
    expect(onSubmitReply).toHaveBeenCalledWith('note-1', '{}', '{}');
  });
});

describe('NoteCard — nested notes', () => {
  it('renders depth marker for depth > 0', () => {
    const props = defaultProps({ note: makeNote({ depth: 2 }), indent: 48 });
    const { container } = render(<NoteCard {...props} />);

    // Depth marker (vertical line / diamond / arrow depending on theme) is
    // rendered as .note-depth-marker, positioned via inline `left`.
    const marker = container.querySelector('.note-depth-marker');
    expect(marker).toBeInTheDocument();
  });

  it('does NOT render depth marker for depth 0 (top-level)', () => {
    const props = defaultProps({ note: makeNote({ depth: 0 }) });
    const { container } = render(<NoteCard {...props} />);
    expect(container.querySelector('.note-depth-marker')).not.toBeInTheDocument();
  });
});

describe('NoteCard — edge cases', () => {
  it('handles malformed properties JSON gracefully (no crash)', () => {
    const props = defaultProps({
      note: makeNote({ properties: '{INVALID JSON}' }),
    });
    expect(() => render(<NoteCard {...props} />)).not.toThrow();
  });

  it('handles empty content string gracefully', () => {
    const props = defaultProps({ note: makeNote({ content: '' }) });
    expect(() => render(<NoteCard {...props} />)).not.toThrow();
  });

  it('handles extremely long note title without layout crash', () => {
    const longText = 'A'.repeat(2000);
    const props = defaultProps({
      note: makeNote({
        content: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: longText }] }] }),
      }),
    });
    expect(() => render(<NoteCard {...props} />)).not.toThrow();
    expect(screen.getByTestId('tiptap-render')).toBeInTheDocument();
  });

  it('renders opacity 0.3 when note is being dragged (draggedId matches)', () => {
    const props = defaultProps({ draggedId: 'note-1' });
    const { container } = render(<NoteCard {...props} />);
    const card = container.querySelector('.note-card') as HTMLElement;
    expect(card.style.opacity).toBe('0.3');
  });

  it('renders full opacity when draggedId does not match', () => {
    const props = defaultProps({ draggedId: 'other-note' });
    const { container } = render(<NoteCard {...props} />);
    const card = container.querySelector('.note-card') as HTMLElement;
    expect(card.style.opacity).toBe('1');
  });
});

// ── Branch toggle + swipe gestures ─────────────────────────────────────

/**
 * One finger down or moving. Both lists are filled because a real browser
 * fills both, and the gesture tracks its finger by `identifier`.
 */
const at = (x: number, y = 0, id = 0) => {
  const t = { clientX: x, clientY: y, identifier: id };
  return { touches: [t], changedTouches: [t] };
};

/** The same finger lifting: gone from `touches`, still in `changedTouches`. */
const lift = (x: number, y = 0, id = 0) => ({
  touches: [],
  changedTouches: [{ clientX: x, clientY: y, identifier: id }],
});

/** Drive a horizontal swipe across the card's swipeable layer. */
function swipe(dx: number) {
  const card = document.querySelector('.note-card-swipeable') as HTMLElement;
  fireEvent.touchStart(card, at(100));
  fireEvent.touchMove(card, at(100 + dx));
  fireEvent.touchEnd(card, lift(100 + dx));
}

describe('NoteCard — branch toggle', () => {
  it('shows no toggle for a note without children', () => {
    render(<NoteCard {...defaultProps()} />);
    expect(document.querySelector('.branch-toggle')).toBeNull();
  });

  it('shows a toggle on an expanded note with children', () => {
    // The old UI only rendered the `↳ N` chip while collapsed, so an expanded
    // branch had no visible way to fold it at all.
    render(<NoteCard {...defaultProps({ hasChildren: true, isCollapsed: false })} />);
    const toggle = document.querySelector('.branch-toggle')!;
    expect(toggle).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  it('shows the hidden-child count only while collapsed', () => {
    const { rerender } = render(
      <NoteCard {...defaultProps({ hasChildren: true, isCollapsed: false, collapsedChildCount: 0 })} />,
    );
    expect(document.querySelector('.branch-toggle')!.textContent).toBe('');

    rerender(
      <NoteCard {...defaultProps({ hasChildren: true, isCollapsed: true, collapsedChildCount: 3 })} />,
    );
    const toggle = document.querySelector('.branch-toggle')!;
    expect(toggle.textContent).toContain('3');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('toggles the branch on click instead of opening the context menu', () => {
    // The old chip called openContextMenu — it looked like an expander but
    // opened a menu, which is the wart this replaces.
    const onToggleCollapse = vi.fn();
    const openContextMenu = vi.fn();
    render(
      <NoteCard {...defaultProps({ hasChildren: true, isCollapsed: true, collapsedChildCount: 2, onToggleCollapse, openContextMenu })} />,
    );

    fireEvent.click(document.querySelector('.branch-toggle')!);

    expect(onToggleCollapse).toHaveBeenCalledWith('note-1');
    expect(openContextMenu).not.toHaveBeenCalled();
  });
});

describe('NoteCard — swipe gestures', () => {
  it('opens the editor on a right swipe', () => {
    const onStartEdit = vi.fn();
    render(<NoteCard {...defaultProps({ onStartEdit })} />);

    swipe(60);

    expect(onStartEdit).toHaveBeenCalledWith('note-1');
  });

  it('ignores a right swipe too short to count', () => {
    const onStartEdit = vi.fn();
    render(<NoteCard {...defaultProps({ onStartEdit })} />);

    swipe(20);

    expect(onStartEdit).not.toHaveBeenCalled();
  });

  it('does not change status on a right swipe any more', () => {
    // Swipe-right used to cycle todo→doing→done, which wrote to the DB.
    const db = makeMockDb();
    render(<NoteCard {...defaultProps({ db, onStartEdit: vi.fn() })} />);

    swipe(60);

    expect(db.exec).not.toHaveBeenCalled();
  });

  it('stays inert when editing is not permitted', () => {
    // Feed withholds onStartEdit from a reader; the swipe must be a no-op.
    const db = makeMockDb();
    render(<NoteCard {...defaultProps({ db, onStartEdit: undefined })} />);

    expect(() => swipe(60)).not.toThrow();
    expect(db.exec).not.toHaveBeenCalled();
  });

  it('still starts a reply on a left swipe', () => {
    const onStartReply = vi.fn();
    render(<NoteCard {...defaultProps({ onStartReply, onStartEdit: vi.fn() })} />);

    swipe(-60);

    expect(onStartReply).toHaveBeenCalledWith('note-1');
  });

  it('shows the reply hint on the side the swipe uncovers', () => {
    render(<NoteCard {...defaultProps({ onStartReply: vi.fn(), onStartEdit: vi.fn() })} />);
    const card = document.querySelector('.note-card-swipeable') as HTMLElement;
    const hint = document.querySelector('.swipe-reply-hint') as HTMLElement;

    fireEvent.touchStart(card, at(100));
    fireEvent.touchMove(card, at(60));

    return new Promise<void>(resolve => requestAnimationFrame(() => {
      expect(hint.classList.contains('visible')).toBe(true);
      resolve();
    }));
  });

  // A left swipe moves the card LEFT, so the strip it uncovers is on the right.
  // The hint used to be anchored at `right: calc(100% + 6px)` — entirely
  // outside the wrapper on the opposite side, i.e. never actually visible.
  it('anchors the reply hint inside the strip the swipe uncovers', async () => {
    const css = await import('node:fs/promises').then(fs => fs.readFile('src/index.css', 'utf-8'));
    const block = css.slice(css.indexOf('.swipe-reply-hint {'));
    const rule = block.slice(0, block.indexOf('}'));
    const right = /right:\s*([^;]+);/.exec(rule)?.[1].trim();
    expect(right).toBeDefined();
    expect(right).not.toContain('100%');
    expect(parseInt(right!, 10)).toBeLessThan(96); // inside the swipe travel
    expect(rule).not.toContain('left:');
  });

  it('ends the gesture even when touchend misses the card node', () => {
    // The virtualizer recycles card nodes; a touchend dispatched anywhere must
    // still settle the swipe, or the card stays frozen mid-drag.
    const onStartReply = vi.fn();
    render(<NoteCard {...defaultProps({ onStartReply, onStartEdit: vi.fn() })} />);
    const card = document.querySelector('.note-card-swipeable') as HTMLElement;

    fireEvent.touchStart(card, at(100));
    fireEvent.touchMove(card, at(30));
    fireEvent.touchEnd(document.body, lift(30));

    expect(onStartReply).toHaveBeenCalledWith('note-1');
    expect(card.style.transform).toBe('');
  });

  it('settles the card when the browser cancels the touch', () => {
    const onStartReply = vi.fn();
    render(<NoteCard {...defaultProps({ onStartReply, onStartEdit: vi.fn() })} />);
    const card = document.querySelector('.note-card-swipeable') as HTMLElement;

    fireEvent.touchStart(card, at(100));
    fireEvent.touchMove(card, at(30));
    fireEvent.touchCancel(document.body, lift(30));

    expect(onStartReply).not.toHaveBeenCalled();
    expect(card.style.transform).toBe('');
  });

  it('drops the gesture listeners when the card unmounts mid-swipe', () => {
    const onStartReply = vi.fn();
    const { unmount } = render(<NoteCard {...defaultProps({ onStartReply, onStartEdit: vi.fn() })} />);
    const card = document.querySelector('.note-card-swipeable') as HTMLElement;

    fireEvent.touchStart(card, at(100));
    fireEvent.touchMove(card, at(30));
    unmount();
    fireEvent.touchEnd(document.body, lift(30));

    expect(onStartReply).not.toHaveBeenCalled();
  });
});

// ── Child status inheritance ───────────────────────────────────────────

import { setDefaultNoteStatus } from '../../utils/defaultNoteStatus';

/** Status the reply composer was seeded with. */
const replyStatus = () =>
  JSON.parse(screen.getByTestId('tweet-editor').getAttribute('data-initial-props')!).status;

describe('NoteCard — reply inherits the parent kind', () => {
  afterEach(() => setDefaultNoteStatus('todo'));

  it('a reply to a task is a task', () => {
    const props = defaultProps({
      note: makeNote({ properties: JSON.stringify({ status: 'todo' }) }),
      isReplying: true,
    });
    render(<NoteCard {...props} />);
    expect(replyStatus()).toBe('todo');
  });

  it('a reply to a note is a note', () => {
    const props = defaultProps({
      note: makeNote({ properties: JSON.stringify({ status: 'note' }) }),
      isReplying: true,
    });
    render(<NoteCard {...props} />);
    expect(replyStatus()).toBe('note');
  });

  it('inherits from a parent mid-progress, not its exact status', () => {
    const props = defaultProps({
      note: makeNote({ properties: JSON.stringify({ status: 'doing' }) }),
      isReplying: true,
    });
    render(<NoteCard {...props} />);
    expect(replyStatus()).toBe('todo');
  });

  it('inheritance beats the default-status setting', () => {
    // The regression: with the default set to 'note', replying to a todo
    // produced a plain note instead of a subtask.
    setDefaultNoteStatus('note');
    const props = defaultProps({
      note: makeNote({ properties: JSON.stringify({ status: 'todo' }) }),
      isReplying: true,
    });
    render(<NoteCard {...props} />);
    expect(replyStatus()).toBe('todo');
  });

  it('inheritance beats the setting in the other direction too', () => {
    setDefaultNoteStatus('todo');
    const props = defaultProps({
      note: makeNote({ properties: JSON.stringify({ status: 'note' }) }),
      isReplying: true,
    });
    render(<NoteCard {...props} />);
    expect(replyStatus()).toBe('note');
  });
});

describe('NoteCard — swipe performance', () => {
  it('does not re-render while a swipe is in progress', () => {
    // The regression this guards: swipeOffset used to live in React state, so
    // every touchmove re-rendered the card — TiptapRender and all — once per
    // frame for the whole gesture. That is what made swiping feel sticky.
    render(<NoteCard {...defaultProps({ onStartEdit: vi.fn(), onStartReply: vi.fn() })} />);
    const before = counters.tiptapRenders;
    expect(before).toBeGreaterThan(0); // the counter is actually wired up

    const card = document.querySelector('.note-card-swipeable') as HTMLElement;
    fireEvent.touchStart(card, at(100));
    for (let x = 105; x <= 160; x += 5) fireEvent.touchMove(card, at(x));

    expect(counters.tiptapRenders).toBe(before);
  });

  it('moves the card by writing transform directly to the DOM', () => {
    render(<NoteCard {...defaultProps({ onStartEdit: vi.fn() })} />);
    const card = document.querySelector('.note-card-swipeable') as HTMLElement;

    fireEvent.touchStart(card, at(100));
    fireEvent.touchMove(card, at(140));

    // The paint runs in a rAF; flush it.
    return new Promise<void>(resolve => requestAnimationFrame(() => {
      expect(card.style.transform).toBe('translateX(40px)');
      expect(card.style.willChange).toBe('transform');
      resolve();
    }));
  });

  it('clamps the offset so the card cannot be dragged off screen', () => {
    render(<NoteCard {...defaultProps({ onStartEdit: vi.fn() })} />);
    const card = document.querySelector('.note-card-swipeable') as HTMLElement;

    fireEvent.touchStart(card, at(100));
    fireEvent.touchMove(card, at(400));

    return new Promise<void>(resolve => requestAnimationFrame(() => {
      expect(card.style.transform).toBe('translateX(96px)');
      resolve();
    }));
  });

  it('leaves the card alone for a vertical drag, so the feed can scroll', () => {
    render(<NoteCard {...defaultProps({ onStartEdit: vi.fn() })} />);
    const card = document.querySelector('.note-card-swipeable') as HTMLElement;

    fireEvent.touchStart(card, at(100, 100));
    fireEvent.touchMove(card, at(103, 160));

    return new Promise<void>(resolve => requestAnimationFrame(() => {
      expect(card.style.transform).toBe('');
      resolve();
    }));
  });
});

// Three ways the gesture used to act on the wrong note, or on no note at all.
describe('NoteCard — gesture ownership', () => {
  afterEach(() => vi.useRealTimers());

  it('drops the pending long-press when the row is recycled onto another note', () => {
    // The virtualizer remaps a row mid-press. The timer closes over the note.id
    // it was armed for, so left running it opened Delete/Pin for a note that is
    // no longer under the finger.
    vi.useFakeTimers();
    const openContextMenuAt = vi.fn();
    const { rerender } = render(<NoteCard {...defaultProps({ openContextMenuAt })} />);
    const card = document.querySelector('.note-card-swipeable') as HTMLElement;

    fireEvent.touchStart(card, at(100));
    rerender(<NoteCard {...defaultProps({ openContextMenuAt, note: makeNote({ id: 'note-2' }) })} />);
    vi.advanceTimersByTime(600);

    expect(openContextMenuAt).not.toHaveBeenCalled();
  });

  it('does not leave the first finger\'s long-press armed when a second lands', () => {
    // Timer 1 used to keep ticking, so the context menu popped open on top of
    // the swipe the second finger had just performed.
    vi.useFakeTimers();
    const openContextMenuAt = vi.fn();
    render(<NoteCard {...defaultProps({ openContextMenuAt, onStartReply: vi.fn() })} />);
    const card = document.querySelector('.note-card-swipeable') as HTMLElement;

    fireEvent.touchStart(card, at(100, 0, 0));
    fireEvent.touchStart(card, at(100, 0, 1));
    fireEvent.touchMove(card, at(20, 0, 1));
    fireEvent.touchEnd(card, lift(20, 0, 1));
    vi.advanceTimersByTime(600);

    expect(openContextMenuAt).not.toHaveBeenCalled();
  });

  it('keeps a diagonal flick a scroll however far it later drifts sideways', () => {
    // The axis guard was unreachable: it only ran in the branch that had
    // already established |dx| > |dy|. A diagonal scroll therefore latched into
    // a swipe as soon as it drifted sideways — and committed the edit on lift.
    const onStartEdit = vi.fn();
    render(<NoteCard {...defaultProps({ onStartEdit })} />);
    const card = document.querySelector('.note-card-swipeable') as HTMLElement;

    fireEvent.touchStart(card, at(100, 100));
    fireEvent.touchMove(card, at(106, 160)); // mostly vertical: this is a scroll
    fireEvent.touchMove(card, at(220, 170)); // now mostly sideways — too late
    fireEvent.touchEnd(card, lift(220, 170));

    expect(onStartEdit).not.toHaveBeenCalled();
    expect(card.style.transform).toBe('');
  });

  it('reacts only to the finger that started its own gesture', () => {
    // Both cards used to read touches[0], so each followed the other's finger
    // and the first touchend committed both swipes at once.
    const onStartReply = vi.fn();
    render(
      <>
        <NoteCard {...defaultProps({ note: makeNote({ id: 'card-a' }), onStartReply })} />
        <NoteCard {...defaultProps({ note: makeNote({ id: 'card-b' }), onStartReply })} />
      </>
    );
    const [cardA, cardB] = Array.from(
      document.querySelectorAll('.note-card-swipeable')
    ) as HTMLElement[];

    fireEvent.touchStart(cardA, at(100, 0, 0));
    fireEvent.touchStart(cardB, at(100, 0, 1));
    // Finger 0 drags card A left, far enough to commit a reply.
    fireEvent.touchMove(cardA, at(20, 0, 0));
    fireEvent.touchEnd(cardA, lift(20, 0, 0));

    expect(onStartReply).toHaveBeenCalledTimes(1);
    expect(onStartReply).toHaveBeenCalledWith('card-a');
    expect(cardB.style.transform).toBe('');
  });
});
