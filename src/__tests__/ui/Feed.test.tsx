// @vitest-environment happy-dom

/**
 * Feed UI tests (src/components/Feed.tsx)
 *
 * Feed is a heavily context-dependent, virtualised component.
 * Strategy:
 *  - Mock all contexts (useDB, useCrypto) and the data hook (useNotes)
 *  - Mock @tanstack/react-virtual so virtualiser renders every item
 *  - Mock NoteCard, TweetEditor, NoteModal as lightweight stubs
 *  - Test Feed behaviour: empty state, note count, search/tag/date filtering,
 *    context menu, delete confirmation
 */

import '@testing-library/jest-dom';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ──────────────────────────────────────────────────────────────

// useNotes — controls the notes data the Feed receives
const mockUseNotes = vi.fn();

vi.mock('../../db/hooks', () => ({
  // useNotes now returns { notes, loading }. Existing tests set an array via
  // mockReturnValue — wrap it so they keep working without edits.
  useNotes: (...args: any[]) => {
    const r = mockUseNotes(...args);
    return Array.isArray(r) ? { notes: r, loading: false } : r;
  },
}));

// useDB — provides the database instance
const mockDb: any = {
  exec: vi.fn().mockResolvedValue(undefined),
  execA: vi.fn().mockResolvedValue([]),
  execO: vi.fn().mockResolvedValue([]),
};

vi.mock('../../db/DBContext', () => ({
  useDB: () => mockDb,
}));

// useCrypto — identity encrypt/decrypt + per-feed variants
vi.mock('../../crypto/CryptoContext', () => ({
  useCrypto: () => ({
    encrypt: (s: string) => s,
    decrypt: (s: string) => s,
    encryptForFeed: (s: string) => s,
    decryptForFeed: (s: string) => s,
  }),
}));

// @tanstack/react-virtual — render ALL items synchronously without scrolling
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 100,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, i) => ({
        key: `vi-${i}`,
        index: i,
        start: i * 100,
        size: 100,
      })),
    measureElement: vi.fn(),
    scrollToIndex: vi.fn(),
    scrollToOffset: vi.fn(),
    scrollElement: null,
  }),
}));

// NoteCard — lightweight stub that exposes the note id for assertions.
// The drag handle is exposed too, so the touch-drag gesture can be driven from
// a test without pulling in the real card.
vi.mock('../../components/NoteCard', () => ({
  NoteCard: ({ note, openContextMenu, onTouchDragStart }: any) => (
    <div
      data-testid="note-card"
      data-note-id={note.id}
      onContextMenu={(e: any) => openContextMenu(e, note.id)}
    >
      <span
        data-testid={`drag-handle-${note.id}`}
        onTouchStart={(e: any) => onTouchDragStart?.(note.id, e.changedTouches[0])}
      />
      {note.id}
    </div>
  ),
}));

// TweetEditor — stub
vi.mock('../../components/TiptapEditor', () => ({
  TweetEditor: ({ placeholder }: any) => (
    <div data-testid="tweet-editor">{placeholder}</div>
  ),
}));

// TiptapRender — stub
vi.mock('../../editor/TiptapViewer', () => ({
  TiptapRender: ({ astString }: { astString: string }) => (
    <div data-testid="tiptap-render">{astString}</div>
  ),
}));

// NoteModal — stub
vi.mock('../../components/NoteModal', () => ({
  NoteModal: ({ noteId, onClose }: { noteId: string; onClose: () => void }) => (
    <div data-testid="note-modal">
      <span>{noteId}</span>
      <button onClick={onClose}>Close modal</button>
    </div>
  ),
}));

// ── Component under test ───────────────────────────────────────────────
import { Feed } from '../../components/Feed';

// ── Helpers ────────────────────────────────────────────────────────────

function makeNote(overrides: Partial<any> = {}): any {
  const id = overrides.id ?? `note-${Math.random().toString(36).slice(2)}`;
  return {
    id,
    parent_id: null,
    author_id: 'local-user',
    content: JSON.stringify({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: overrides.text ?? 'Sample note' }] }],
    }),
    properties: '{}',
    created_at: Date.now(),
    updated_at: Date.now(),
    sort_key: 'a',
    depth: 0,
    feed_id: null,
    is_deleted: 0,
    view_mode: 'normal',
    ...overrides,
  };
}

function renderFeed(props: Partial<React.ComponentProps<typeof Feed>> = {}) {
  return render(<Feed feedId={null} parentId={null} {...props} />);
}

// Stub document.querySelector used by useVirtualizer's getScrollElement
beforeEach(() => {
  vi.spyOn(document, 'querySelector').mockImplementation((sel) => {
    if (sel === '.main-content') return document.createElement('div');
    return null;
  });
  mockDb.exec.mockClear();
  mockDb.execA.mockClear();
  mockDb.execO.mockReset().mockResolvedValue([]);
});

/** The branch query of deleteBranches answers with these ids as live rows. */
const branchQueryReturns = (ids: string[]) =>
  mockDb.execO.mockImplementation(async (sql: string) => sql.includes('WITH RECURSIVE')
    ? ids.map(id => ({ id, content: 'c', properties: 'p', feed_id: null }))
    : []);

// ── Tests ──────────────────────────────────────────────────────────────

describe('Feed — empty state', () => {
  it('shows empty-state message when there are no notes', () => {
    mockUseNotes.mockReturnValue([]);
    renderFeed();
    expect(screen.getByText(/Пусто\. Напиши что-нибудь первым!/)).toBeInTheDocument();
  });

  it('does not render any NoteCard when notes is empty', () => {
    mockUseNotes.mockReturnValue([]);
    renderFeed();
    expect(screen.queryAllByTestId('note-card')).toHaveLength(0);
  });
});

describe('Feed — note list rendering', () => {
  it('renders one NoteCard per note', () => {
    const notes = [makeNote({ id: 'n1' }), makeNote({ id: 'n2' }), makeNote({ id: 'n3' })];
    mockUseNotes.mockReturnValue(notes);
    renderFeed();
    expect(screen.getAllByTestId('note-card')).toHaveLength(3);
  });

  it('renders NoteCards with correct note ids', () => {
    const notes = [makeNote({ id: 'alpha' }), makeNote({ id: 'beta' })];
    mockUseNotes.mockReturnValue(notes);
    renderFeed();
    expect(screen.getByText('alpha')).toBeInTheDocument();
    expect(screen.getByText('beta')).toBeInTheDocument();
  });

  it('shows collapse/expand toolbar button', () => {
    mockUseNotes.mockReturnValue([makeNote()]);
    renderFeed();
    expect(screen.getByText(/Свернуть всё|Развернуть всё/)).toBeInTheDocument();
  });
});

describe('Feed — search filtering', () => {
  it('shows "Ничего не найдено" when search matches nothing', () => {
    const notes = [makeNote({ text: 'Apple pie recipe' })];
    mockUseNotes.mockReturnValue(notes);
    renderFeed({ searchQuery: 'quantum physics' });
    expect(screen.getByText('Ничего не найдено')).toBeInTheDocument();
    expect(screen.queryAllByTestId('note-card')).toHaveLength(0);
  });

  it('shows matching note when search query matches content', () => {
    const notes = [
      makeNote({ id: 'match', text: 'Hello Nostr world' }),
      makeNote({ id: 'no-match', text: 'Unrelated content' }),
    ];
    mockUseNotes.mockReturnValue(notes);
    renderFeed({ searchQuery: 'nostr' });
    const cards = screen.getAllByTestId('note-card');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveAttribute('data-note-id', 'match');
  });

  it('is case-insensitive', () => {
    const notes = [makeNote({ id: 'n1', text: 'UPPERCASE text' })];
    mockUseNotes.mockReturnValue(notes);
    renderFeed({ searchQuery: 'uppercase' });
    expect(screen.getAllByTestId('note-card')).toHaveLength(1);
  });

  it('shows all notes when search query is empty', () => {
    const notes = [makeNote(), makeNote(), makeNote()];
    mockUseNotes.mockReturnValue(notes);
    renderFeed({ searchQuery: '' });
    expect(screen.getAllByTestId('note-card')).toHaveLength(3);
  });
});

describe('Feed — tag filtering', () => {
  it('shows only notes that contain the selected tag', () => {
    const notes = [
      makeNote({ id: 'tagged', text: 'Post about #react' }),
      makeNote({ id: 'untagged', text: 'Post about cooking' }),
    ];
    mockUseNotes.mockReturnValue(notes);
    renderFeed({ selectedTags: new Set(['#react']) });
    const cards = screen.getAllByTestId('note-card');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveAttribute('data-note-id', 'tagged');
  });

  it('shows "Ничего не найдено" when no notes match the tag', () => {
    const notes = [makeNote({ text: 'No tags here' })];
    mockUseNotes.mockReturnValue(notes);
    renderFeed({ selectedTags: new Set(['#nonexistent']) });
    expect(screen.getByText('Ничего не найдено')).toBeInTheDocument();
  });
});

describe('Feed — date filtering', () => {
  it('shows only notes from the selected date', () => {
    const targetDate = '2024-06-15';
    const inDate = makeNote({ id: 'in', created_at: new Date(`${targetDate}T12:00:00Z`).getTime() });
    const outDate = makeNote({ id: 'out', created_at: new Date('2024-01-01T12:00:00Z').getTime() });
    mockUseNotes.mockReturnValue([inDate, outDate]);

    renderFeed({ selectedDate: targetDate });
    const cards = screen.getAllByTestId('note-card');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveAttribute('data-note-id', 'in');
  });
});

describe('Feed — context menu', () => {
  it('shows context menu on right-click of a NoteCard', () => {
    const notes = [makeNote({ id: 'n1' })];
    mockUseNotes.mockReturnValue(notes);
    renderFeed();

    const card = screen.getByTestId('note-card');
    fireEvent.contextMenu(card);

    // Context menu items: Reply now lives as a chip on the card itself, not in
    // this menu. Edit/Delete are still here.
    expect(screen.getByText('Редактировать')).toBeInTheDocument();
    expect(screen.getByText(/Удалить/)).toBeInTheDocument();
  });

  it('closes context menu when clicking the overlay', () => {
    const notes = [makeNote({ id: 'n1' })];
    mockUseNotes.mockReturnValue(notes);
    renderFeed();

    const card = screen.getByTestId('note-card');
    fireEvent.contextMenu(card);
    expect(screen.getByText('Редактировать')).toBeInTheDocument();

    // Navigate up from the button → menu box → overlay (which has closeContextMenu)
    const overlay = screen.getByText('Редактировать').closest('[style*="4000"]') as HTMLElement;
    fireEvent.click(overlay);

    expect(screen.queryByText('Редактировать')).not.toBeInTheDocument();
  });

  it('shows delete confirmation modal when "Удалить" is clicked in context menu', async () => {
    const notes = [makeNote({ id: 'n1' })];
    mockUseNotes.mockReturnValue(notes);
    renderFeed();

    fireEvent.contextMenu(screen.getByTestId('note-card'));
    fireEvent.click(screen.getByText(/Удалить/));

    await waitFor(() => {
      expect(screen.getByText(/Удалить этот шиф\?/)).toBeInTheDocument();
    });
  });

  it('cancels delete confirmation without calling db.exec', async () => {
    const notes = [makeNote({ id: 'n1' })];
    mockUseNotes.mockReturnValue(notes);
    renderFeed();

    fireEvent.contextMenu(screen.getByTestId('note-card'));
    fireEvent.click(screen.getByText(/Удалить/));

    await waitFor(() => screen.getByText('Отмена'));
    fireEvent.click(screen.getByText('Отмена'));

    expect(screen.queryByText(/Удалить этот шиф\?/)).not.toBeInTheDocument();
    expect(mockDb.exec).not.toHaveBeenCalledWith(
      expect.stringContaining('is_deleted'),
      expect.anything()
    );
  });

  it('calls db.exec to soft-delete when confirm is clicked', async () => {
    const notes = [makeNote({ id: 'del-me' })];
    mockUseNotes.mockReturnValue(notes);
    branchQueryReturns(['del-me']);
    renderFeed();

    fireEvent.contextMenu(screen.getByTestId('note-card'));
    fireEvent.click(screen.getByText(/Удалить/));

    await waitFor(() => screen.getByText(/Удалить этот шиф\?/));
    // The confirm button is the red danger button in the modal
    const confirmBtn = screen.getByRole('button', { name: 'Удалить' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockDb.exec).toHaveBeenCalledWith(
        expect.stringContaining('is_deleted'),
        expect.arrayContaining(['del-me'])
      );
    });
  });

  // Delete takes the whole branch (deleteWithChildren). A collapsed branch
  // hides how much that is, so both the menu item and the confirmation have to
  // say it out loud.
  describe('branch delete warning', () => {
    const branch = () => [
      makeNote({ id: 'root' }),
      makeNote({ id: 'kid-1', parent_id: 'root', depth: 1 }),
      makeNote({ id: 'kid-2', parent_id: 'root', depth: 1 }),
      makeNote({ id: 'grandkid', parent_id: 'kid-1', depth: 2 }),
    ];

    const openDeleteFor = async (noteId: string) => {
      const card = screen.getAllByTestId('note-card').find(c => c.getAttribute('data-note-id') === noteId)!;
      fireEvent.contextMenu(card);
      fireEvent.click(screen.getByText(/Удалить/));
      await waitFor(() => screen.getByText(/Удалить этот шиф\?/));
    };

    it('counts the whole subtree, not just direct children', async () => {
      mockUseNotes.mockReturnValue(branch());
      renderFeed();

      await openDeleteFor('root');

      expect(screen.getByText(/ещё 3 ответа/)).toBeInTheDocument();
    });

    it('uses the singular form for a single child', async () => {
      mockUseNotes.mockReturnValue([
        makeNote({ id: 'root' }),
        makeNote({ id: 'kid-1', parent_id: 'root', depth: 1 }),
      ]);
      renderFeed();

      await openDeleteFor('root');

      expect(screen.getByText(/ещё 1 ответ\./)).toBeInTheDocument();
    });

    it('names the branch size on the context menu item itself', () => {
      mockUseNotes.mockReturnValue(branch());
      renderFeed();

      const card = screen.getAllByTestId('note-card').find(c => c.getAttribute('data-note-id') === 'root')!;
      fireEvent.contextMenu(card);

      expect(screen.getByText('Удалить ветку (4)')).toBeInTheDocument();
    });

    it('says nothing extra for a leaf note', async () => {
      mockUseNotes.mockReturnValue(branch());
      renderFeed();

      await openDeleteFor('grandkid');

      expect(screen.queryByText(/вложен/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Удалить' })).toBeInTheDocument();
    });

    it('survives a cyclic parent chain instead of hanging', async () => {
      // CRDT sync from two devices can produce A.parent=B, B.parent=A.
      mockUseNotes.mockReturnValue([
        makeNote({ id: 'a', parent_id: 'b' }),
        makeNote({ id: 'b', parent_id: 'a' }),
      ]);
      renderFeed();

      const card = screen.getAllByTestId('note-card')[0];
      fireEvent.contextMenu(card);

      expect(screen.getByText(/Удалить/)).toBeInTheDocument();
    });

    // The count side was cycle-safe while the delete itself was not: the
    // recursive CTE used UNION ALL, which never terminates on a cycle, so the
    // confirmation rendered fine and the delete then hung.
    it('deletes a cyclic branch with a terminating query', async () => {
      mockUseNotes.mockReturnValue([
        makeNote({ id: 'a', parent_id: 'b' }),
        makeNote({ id: 'b', parent_id: 'a' }),
      ]);
      renderFeed();

      const card = screen.getAllByTestId('note-card')[0];
      fireEvent.contextMenu(card);
      fireEvent.click(screen.getByText(/Удалить/));
      await waitFor(() => screen.getByText(/Удалить этот шиф\?/));
      // A cycle means the note has a "child", so this is the branch button.
      fireEvent.click(screen.getByRole('button', { name: 'Удалить ветку' }));

      // The real-engine version of this lives in noteDeletion.test.ts.
      await waitFor(() => expect(mockDb.execO.mock.calls.some(([q]: [string]) => q.includes('WITH RECURSIVE'))).toBe(true));
      const sql = mockDb.execO.mock.calls.find(([q]: [string]) => q.includes('WITH RECURSIVE'))![0] as string;
      expect(sql).not.toContain('UNION ALL'); // UNION dedupes; UNION ALL loops
    });
  });
});

describe('Feed — collapse / expand all', () => {
  it('toggles "Свернуть всё" → "Развернуть всё" after click', () => {
    const notes = [makeNote(), makeNote()];
    mockUseNotes.mockReturnValue(notes);
    renderFeed();

    const btn = screen.getByText('Свернуть всё');
    fireEvent.click(btn);
    expect(screen.getByText('Развернуть всё')).toBeInTheDocument();
  });

  it('restores "Свернуть всё" on second click', () => {
    const notes = [makeNote(), makeNote()];
    mockUseNotes.mockReturnValue(notes);
    renderFeed();

    const btn = screen.getByText('Свернуть всё');
    fireEvent.click(btn);
    fireEvent.click(screen.getByText('Развернуть всё'));
    expect(screen.getByText('Свернуть всё')).toBeInTheDocument();
  });
});

describe('Feed — large datasets (virtualiser)', () => {
  it('renders 100 notes without throwing', () => {
    const notes = Array.from({ length: 100 }, (_, i) => makeNote({ id: `n${i}` }));
    mockUseNotes.mockReturnValue(notes);
    expect(() => renderFeed()).not.toThrow();
    expect(screen.getAllByTestId('note-card')).toHaveLength(100);
  });
});

// The touch drag installs window-level listeners, so every finger on screen
// reaches them. It has to react only to the one that started it.
describe('Feed — touch drag ownership', () => {
  const finger = (id: number, x = 10, y = 10) => {
    const t = { clientX: x, clientY: y, identifier: id };
    return { touches: [t], changedTouches: [t] };
  };
  // document.querySelector is stubbed in beforeEach; go through body instead.
  const ghost = () => document.body.querySelector('.sn-portal-drag-ghost');

  const startDragOn = (noteId: string, touchId = 0) => {
    fireEvent.touchStart(screen.getByTestId(`drag-handle-${noteId}`), finger(touchId));
  };

  it('shows the drag ghost once a drag starts', () => {
    mockUseNotes.mockReturnValue([makeNote({ id: 'n1' })]);
    renderFeed();

    startDragOn('n1');

    expect(ghost()).not.toBeNull();
  });

  it('ignores a second finger lifting elsewhere', () => {
    // Regression: the end listeners were registered with `once: true` and no
    // identifier check, so a stranger's touchend both consumed the listener and
    // ended this drag.
    mockUseNotes.mockReturnValue([makeNote({ id: 'n1' })]);
    renderFeed();

    startDragOn('n1', 0);
    fireEvent.touchEnd(document.body, { touches: [], changedTouches: [{ clientX: 99, clientY: 99, identifier: 1 }] });

    expect(ghost()).not.toBeNull();
  });

  it('ends the drag when its own finger lifts', () => {
    mockUseNotes.mockReturnValue([makeNote({ id: 'n1' })]);
    renderFeed();

    startDragOn('n1', 0);
    fireEvent.touchEnd(document.body, { touches: [], changedTouches: [{ clientX: 10, clientY: 10, identifier: 0 }] });

    expect(ghost()).toBeNull();
  });

  it('does not stack listeners when a second drag starts mid-drag', () => {
    // Without the teardown, drag 1's listeners stayed on window: its finger
    // lifting still drove state for a drag the user had already replaced.
    mockUseNotes.mockReturnValue([makeNote({ id: 'n1' }), makeNote({ id: 'n2' })]);
    renderFeed();

    startDragOn('n1', 0);
    startDragOn('n2', 1);
    // Finger 0 belonged to the drag that was torn down; it must not end this one.
    fireEvent.touchEnd(document.body, { touches: [], changedTouches: [{ clientX: 10, clientY: 10, identifier: 0 }] });
    expect(ghost()).not.toBeNull();

    fireEvent.touchEnd(document.body, { touches: [], changedTouches: [{ clientX: 10, clientY: 10, identifier: 1 }] });
    expect(ghost()).toBeNull();
  });
});
