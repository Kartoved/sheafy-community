// @vitest-environment happy-dom

/**
 * `[[` suggestions are confined to the feed being edited (BacklinkDropdown.tsx).
 *
 * Every feed is a separate space. The dropdown used to query notes from ALL
 * feeds, so picking a suggestion in feed A created a link that jumped the user
 * into feed B — and with `LIMIT 200` across all feeds, a busy other feed could
 * push the current feed's notes out of the list entirely.
 */

import '@testing-library/jest-dom';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const doc = (text: string) =>
  JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

const ROWS = [
  { id: 'a1', content: doc('Заметка из A'), feed_id: 'feed-a' },
  { id: 'b1', content: doc('Заметка из B'), feed_id: 'feed-b' },
  { id: 'n1', content: doc('Заметка без ленты'), feed_id: null },
];

// A tiny stand-in for SQLite: honours a `feed_id IS ?` filter, otherwise
// returns everything — so the test fails if the query stops filtering.
const execO = vi.fn(async (sql: string, params: unknown[] = []) =>
  /feed_id IS \?/.test(sql) ? ROWS.filter(r => r.feed_id === params[0]) : ROWS,
);

// One stable object, like the real useDB(): `db` is an effect dependency, and a
// fresh object per render would re-run the query forever.
const db = { execO };
vi.mock('../../db/DBContext', () => ({ useDB: () => db }));
vi.mock('../../crypto/CryptoContext', () => ({
  useCrypto: () => ({ decrypt: (s: string) => s, decryptForFeed: (s: string) => s }),
}));

import { BacklinkDropdown } from '../../components/BacklinkDropdown';

const renderFor = (feedId: string | null) =>
  render(
    <BacklinkDropdown
      query=""
      feedId={feedId}
      position={{ top: 0, left: 0 }}
      onSelect={() => {}}
      onCreateNew={() => {}}
      onClose={() => {}}
    />,
  );

describe('BacklinkDropdown feed scope', () => {
  it('suggests only notes from the current feed', async () => {
    renderFor('feed-a');
    expect(await screen.findByText('Заметка из A')).toBeInTheDocument();
    expect(screen.queryByText('Заметка из B')).not.toBeInTheDocument();
    expect(screen.queryByText('Заметка без ленты')).not.toBeInTheDocument();
  });

  it('with no feed, suggests only feed-less notes rather than everything', async () => {
    renderFor(null);
    expect(await screen.findByText('Заметка без ленты')).toBeInTheDocument();
    expect(screen.queryByText('Заметка из A')).not.toBeInTheDocument();
    expect(screen.queryByText('Заметка из B')).not.toBeInTheDocument();
  });
});
