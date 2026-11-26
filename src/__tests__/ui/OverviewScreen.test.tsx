// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SkillStats, SkillTotal } from '../../db/useSkillStats';
import type { InboxData } from '../../db/useInbox';

// ── Mocks ──────────────────────────────────────────────────────────────
let mockStats: SkillStats = { totals: [], grandTotalXp: 0, feedIds: [] };
let mockInbox: InboxData = { groups: [], totalCount: 0 };
let mockStreak: any = {
  state: { current: 0, longest: 0, freezes: 0 },
  multiplier: 0,
  days: [],
};
let mockNickname = 'tester';
const mockSetNickname = vi.fn();

vi.mock('../../db/useSkillStats', async (orig) => {
  const actual = await orig() as any;
  return {
    ...actual,
    useSkillStats: () => mockStats,
  };
});
vi.mock('../../db/useInbox', () => ({
  useInbox: () => mockInbox,
}));
vi.mock('../../db/useDecryptedNotes', () => ({
  useDecryptedNotes: () => [],
}));
vi.mock('../../hooks/useStreak', () => ({
  useStreak: () => mockStreak,
}));
vi.mock('../../crypto/CryptoContext', () => ({
  useCrypto: () => ({ nickname: mockNickname, setNickname: mockSetNickname }),
}));

import { OverviewScreen } from '../../layout/OverviewScreen';
import { PERSONAL_FEED_KEY } from '../../db/useSkillStats';

const FEEDS = [
  { id: 'work', name: 'Work', color: '#f97316' },
  { id: 'home', name: 'Home', color: '#4ade80' },
];

function skill(name: string, totalXp: number, doneCount = 1, byFeed?: Record<string, number>): SkillTotal {
  return {
    name, totalXp, doneCount,
    byFeed: byFeed ?? { [PERSONAL_FEED_KEY]: totalXp },
  };
}

beforeEach(() => {
  mockStats = { totals: [], grandTotalXp: 0, feedIds: [] };
  mockInbox = { groups: [], totalCount: 0 };
  mockStreak = { state: { current: 0, longest: 0, freezes: 0 }, multiplier: 0, days: [] };
  mockNickname = 'tester';
  mockSetNickname.mockReset();
  localStorage.removeItem('sn_overview_feed_filter');
});

describe('OverviewScreen — hero', () => {
  it('renders nickname, LVL, and total XP', () => {
    mockNickname = 'wood';
    mockStats = {
      totals: [skill('reading', 250)],
      grandTotalXp: 250,
      feedIds: [],
    };
    render(<OverviewScreen feeds={FEEDS} onBack={() => {}} onNavigateToNote={() => {}} />);

    expect(screen.getByText('wood')).toBeInTheDocument();
    expect(screen.getByText('LVL 2')).toBeInTheDocument(); // 100 for L1, 250-100 = 150 → into L2 (200 cost)
    // "250 XP" appears in the hero AND in the skill row — both correct.
    expect(screen.getAllByText('250 XP').length).toBeGreaterThan(0);
  });

  it('LVL 1 with 0 XP', () => {
    render(<OverviewScreen feeds={[]} onBack={() => {}} onNavigateToNote={() => {}} />);
    expect(screen.getByText('LVL 1')).toBeInTheDocument();
    expect(screen.getByText('0 XP')).toBeInTheDocument();
  });
});

describe('OverviewScreen — skills section', () => {
  it('shows empty-state hint when no skills', () => {
    render(<OverviewScreen feeds={[]} onBack={() => {}} onNavigateToNote={() => {}} />);
    expect(screen.getByText(/Привяжи скилл/)).toBeInTheDocument();
  });

  it('renders a row per skill with name and XP', () => {
    mockStats = {
      totals: [skill('reading', 100), skill('coding', 50)],
      grandTotalXp: 150,
      feedIds: [],
    };
    render(<OverviewScreen feeds={[]} onBack={() => {}} onNavigateToNote={() => {}} />);
    expect(screen.getByText('reading')).toBeInTheDocument();
    expect(screen.getByText('coding')).toBeInTheDocument();
    expect(screen.getByText('100 XP')).toBeInTheDocument();
    expect(screen.getByText('50 XP')).toBeInTheDocument();
  });

  it('hides feed-filter chips when only personal source exists', () => {
    mockStats = {
      totals: [skill('reading', 50)],
      grandTotalXp: 50,
      feedIds: [],
    };
    render(<OverviewScreen feeds={[]} onBack={() => {}} onNavigateToNote={() => {}} />);
    expect(screen.queryByText('Все потоки')).not.toBeInTheDocument();
  });

  it('shows feed filter chips when shared-feed skills present', () => {
    mockStats = {
      totals: [skill('reading', 60, 2, { [PERSONAL_FEED_KEY]: 30, work: 30 })],
      grandTotalXp: 60,
      feedIds: ['work'],
    };
    render(<OverviewScreen feeds={FEEDS} onBack={() => {}} onNavigateToNote={() => {}} />);
    expect(screen.getByText('Все потоки')).toBeInTheDocument();
    expect(screen.getByText('Личный')).toBeInTheDocument();
    expect(screen.getByText('Work')).toBeInTheDocument();
  });

  it('filter chip switches displayed XP to that feed only', () => {
    mockStats = {
      totals: [skill('reading', 60, 2, { [PERSONAL_FEED_KEY]: 30, work: 30 })],
      grandTotalXp: 60,
      feedIds: ['work'],
    };
    render(<OverviewScreen feeds={FEEDS} onBack={() => {}} onNavigateToNote={() => {}} />);
    // Default = "Все потоки": shows 60 XP both in hero and in the skill row.
    expect(screen.getAllByText('60 XP').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByText('Личный'));
    // After filter, both hero and skill row should show 30 XP (one for personal feed).
    expect(screen.getAllByText('30 XP').length).toBeGreaterThanOrEqual(1);
    // And the original "60 XP" should be gone from the skill row.
    expect(screen.queryByText('60 XP')).not.toBeInTheDocument();
  });

  it('persists the chosen filter in localStorage', () => {
    mockStats = {
      totals: [skill('reading', 60, 2, { [PERSONAL_FEED_KEY]: 30, work: 30 })],
      grandTotalXp: 60,
      feedIds: ['work'],
    };
    render(<OverviewScreen feeds={FEEDS} onBack={() => {}} onNavigateToNote={() => {}} />);
    fireEvent.click(screen.getByText('Work'));
    expect(localStorage.getItem('sn_overview_feed_filter')).toBe('work');
  });
});

describe('OverviewScreen — quests live inside their skill', () => {
  const quest = (id: string, text: string, skill: string | undefined, date = '2026-05-22', feedId: string | null = null) =>
    ({ id, text, status: 'todo', date, feedId, skill });

  it('a skill without quests says so', () => {
    mockStats = { totals: [skill('chess', 50)], grandTotalXp: 50, feedIds: [] };
    render(<OverviewScreen feeds={FEEDS} onBack={() => {}} onNavigateToNote={() => {}} />);
    expect(screen.getByText('нет активных квестов')).toBeInTheDocument();
  });

  it('shows the quest count and the soonest quest under its skill', () => {
    mockStats = { totals: [skill('chess', 50)], grandTotalXp: 50, feedIds: [] };
    mockInbox = {
      totalCount: 2,
      groups: [
        { bucket: 'today',    label: 'Сегодня', items: [quest('a', 'do thing', 'chess')] },
        { bucket: 'tomorrow', label: 'Завтра',  items: [quest('b', 'next thing', 'chess', '2026-05-23')] },
      ],
    };
    render(<OverviewScreen feeds={FEEDS} onBack={() => {}} onNavigateToNote={() => {}} />);
    expect(screen.getByText(/2 квеста · ближайший: do thing/)).toBeInTheDocument();
    expect(screen.queryByText(/next thing/)).not.toBeInTheDocument();
  });

  it('a skill that only has quests so far still shows up', () => {
    mockInbox = { totalCount: 1, groups: [{ bucket: 'today', label: 'Сегодня', items: [quest('a', 'first step', 'english')] }] };
    render(<OverviewScreen feeds={FEEDS} onBack={() => {}} onNavigateToNote={() => {}} />);
    expect(screen.getByText('english')).toBeInTheDocument();
    expect(screen.getByText(/1 квест · ближайший: first step/)).toBeInTheDocument();
  });

  it('tasks without a skill are not quests', () => {
    mockInbox = { totalCount: 1, groups: [{ bucket: 'today', label: 'Сегодня', items: [quest('a', 'plain task', undefined)] }] };
    render(<OverviewScreen feeds={FEEDS} onBack={() => {}} onNavigateToNote={() => {}} />);
    expect(screen.queryByText(/plain task/)).not.toBeInTheDocument();
  });

  it('clicking the quest opens it in its feed', () => {
    const onNav = vi.fn();
    mockInbox = { totalCount: 1, groups: [{ bucket: 'today', label: 'Сегодня', items: [quest('note-42', 'do x', 'chess', '2026-05-22', 'work')] }] };
    render(<OverviewScreen feeds={FEEDS} onBack={() => {}} onNavigateToNote={onNav} />);
    fireEvent.click(screen.getByText(/ближайший: do x/));
    expect(onNav).toHaveBeenCalledWith('note-42', 'work');
  });
});

describe('OverviewScreen — streak in the hero', () => {
  it('shows current streak, freezes, bonus and record', () => {
    mockStreak = { state: { current: 7, longest: 14, freezes: 2 }, multiplier: 7, days: [] };
    render(<OverviewScreen feeds={[]} onBack={() => {}} onNavigateToNote={() => {}} />);
    const row = document.querySelector('.ov-streak-row')!;
    expect(row.textContent).toContain('7 дней подряд');
    expect(row.textContent).toContain('2/3');
    expect(row.textContent).toContain('+7%');
    expect(row.textContent).toContain('рекорд 14');
  });
});

describe('OverviewScreen — header', () => {
  it('back button calls onBack', () => {
    const onBack = vi.fn();
    render(<OverviewScreen feeds={[]} onBack={onBack} onNavigateToNote={() => {}} />);
    fireEvent.click(screen.getByTitle('Назад'));
    expect(onBack).toHaveBeenCalled();
  });

  it('title is "Профиль"', () => {
    render(<OverviewScreen feeds={[]} onBack={() => {}} onNavigateToNote={() => {}} />);
    expect(screen.getByText('Профиль')).toBeInTheDocument();
  });
});

describe('OverviewScreen — nickname edit', () => {
  it('clicking the nickname switches to an input', () => {
    render(<OverviewScreen feeds={[]} onBack={() => {}} onNavigateToNote={() => {}} />);
    fireEvent.click(screen.getByText('tester'));
    expect(screen.getByDisplayValue('tester')).toBeInTheDocument();
  });

  it('enter commits the new nickname via setNickname', () => {
    render(<OverviewScreen feeds={[]} onBack={() => {}} onNavigateToNote={() => {}} />);
    fireEvent.click(screen.getByText('tester'));
    const input = screen.getByDisplayValue('tester');
    fireEvent.change(input, { target: { value: 'wood' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mockSetNickname).toHaveBeenCalledWith('wood');
  });

  it('escape reverts without saving', () => {
    render(<OverviewScreen feeds={[]} onBack={() => {}} onNavigateToNote={() => {}} />);
    fireEvent.click(screen.getByText('tester'));
    const input = screen.getByDisplayValue('tester');
    fireEvent.change(input, { target: { value: 'whoops' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(mockSetNickname).not.toHaveBeenCalled();
  });
});
