// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const RPG_KEY = 'sn_rpg_mode';

import { DashboardPanel } from '../../layout/DashboardPanel';
import type { PomodoroState, PomodoroActions } from '../../hooks/usePomodoro';
import type { StreakInfo } from '../../hooks/useStreak';
import type { DashboardStats } from '../../db/useDashboardStats';

function makeProps(overrides: Partial<React.ComponentProps<typeof DashboardPanel>> = {}) {
  const stats: DashboardStats = {
    todoToday: 0, doingToday: 0, doneToday: 0, totalToday: 0,
    somedayCount: 0, futureCount: 0,
  };
  const pomodoro: PomodoroState = {
    phase: 'idle',
    secondsLeft: 25 * 60,
    isRunning: false,
    taskId: null,
    taskTitle: null,
    completedToday: 0,
    sessionCount: 0,
    accumulatedMinutes: 0,
  };
  const pomodoroActions: PomodoroActions = {
    start: vi.fn(), pause: vi.fn(), resume: vi.fn(),
    finish: vi.fn(), startBreak: vi.fn(), skipBreak: vi.fn(),
    reset: vi.fn(), setTaskTitle: vi.fn(),
  };
  const streak: StreakInfo = {
    state: { current: 0, longest: 0, freezes: 0, lastLogin: '' },
    multiplier: 0, days: [],
  };
  return {
    activeStatusFilter: null,
    onStatusFilter: vi.fn(),
    stats, pomodoro, pomodoroActions, streak,
    nickname: 'tester',
    grandTotalXp: 250,
    ...overrides,
  };
}

describe('DashboardPanel — profile row', () => {
  beforeEach(() => {
    localStorage.removeItem(RPG_KEY);
  });

  it('renders as clickable button when onOpenSkills is provided', () => {
    const onOpen = vi.fn();
    render(<DashboardPanel {...makeProps({ onOpenSkills: onOpen })} />);
    const btn = screen.getByText('tester').closest('button');
    expect(btn).not.toBeNull();
    fireEvent.click(btn!);
    expect(onOpen).toHaveBeenCalled();
  });

  it('renders as non-clickable div when onOpenSkills is missing', () => {
    render(<DashboardPanel {...makeProps({ onOpenSkills: undefined })} />);
    // Nickname still visible — identity shown even without the click target.
    expect(screen.getByText('tester')).toBeInTheDocument();
    expect(screen.getByText('tester').closest('button')).toBeNull();
  });

  it('shows LVL line when RPG mode is on', () => {
    localStorage.setItem(RPG_KEY, '1');
    render(<DashboardPanel {...makeProps({ onOpenSkills: vi.fn(), grandTotalXp: 250 })} />);
    expect(screen.getByText(/LVL/)).toBeInTheDocument();
  });

  it('hides LVL line when RPG mode is off', () => {
    localStorage.setItem(RPG_KEY, '0');
    render(<DashboardPanel {...makeProps({ onOpenSkills: vi.fn(), grandTotalXp: 250 })} />);
    expect(screen.queryByText(/LVL/)).not.toBeInTheDocument();
  });
});

describe('DashboardPanel — streak card gating', () => {
  beforeEach(() => {
    localStorage.removeItem(RPG_KEY);
  });

  it('renders streak card when RPG mode is on', () => {
    localStorage.setItem(RPG_KEY, '1');
    const streak: StreakInfo = {
      state: { current: 5, longest: 10, freezes: 1, lastLogin: '' },
      multiplier: 5, days: [],
    };
    render(<DashboardPanel {...makeProps({ onOpenSkills: vi.fn(), streak })} />);
    expect(screen.getByText('5')).toBeInTheDocument();   // streak current
    expect(screen.getByText('+5%')).toBeInTheDocument();
  });

  it('does not render streak card when RPG mode is off', () => {
    localStorage.setItem(RPG_KEY, '0');
    const streak: StreakInfo = {
      state: { current: 5, longest: 10, freezes: 1, lastLogin: '' },
      multiplier: 5, days: [],
    };
    render(<DashboardPanel {...makeProps({ onOpenSkills: vi.fn(), streak })} />);
    // +5% bonus only lives in the streak card, so its absence is a good marker.
    expect(screen.queryByText('+5%')).not.toBeInTheDocument();
  });
});

describe('DashboardPanel — stat rows', () => {
  beforeEach(() => { localStorage.removeItem(RPG_KEY); });

  it('renders todo/doing/done counts', () => {
    const stats: DashboardStats = {
      todoToday: 3, doingToday: 1, doneToday: 5, totalToday: 9,
      somedayCount: 2, futureCount: 7,
    };
    render(<DashboardPanel {...makeProps({ stats })} />);
    expect(screen.getByText('Надо')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('Делаю')).toBeInTheDocument();
    expect(screen.getByText('Готово')).toBeInTheDocument();
    expect(screen.getByText('5')).toBeInTheDocument();
    expect(screen.getByText('Позже')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument();
  });

  it('clicking a stat row calls onStatusFilter with that status', () => {
    const onFilter = vi.fn();
    const stats: DashboardStats = {
      todoToday: 3, doingToday: 0, doneToday: 0, totalToday: 3,
      somedayCount: 0, futureCount: 0,
    };
    render(<DashboardPanel {...makeProps({ stats, onStatusFilter: onFilter })} />);
    fireEvent.click(screen.getByText('Надо'));
    expect(onFilter).toHaveBeenCalledWith('todo');
  });

  it('clicking active filter clears it (toggle off)', () => {
    const onFilter = vi.fn();
    const stats: DashboardStats = {
      todoToday: 3, doingToday: 0, doneToday: 0, totalToday: 3,
      somedayCount: 0, futureCount: 0,
    };
    render(<DashboardPanel {...makeProps({ stats, activeStatusFilter: 'todo', onStatusFilter: onFilter })} />);
    fireEvent.click(screen.getByText('Надо'));
    expect(onFilter).toHaveBeenCalledWith(null);
  });
});

describe('DashboardPanel — pomodoro XP display', () => {
  beforeEach(() => { localStorage.removeItem(RPG_KEY); });

  it('shows accumulated XP counter only when RPG mode is on', () => {
    localStorage.setItem(RPG_KEY, '1');
    const pomodoro: PomodoroState = {
      phase: 'work', isRunning: true, secondsLeft: 1500,
      taskId: null, taskTitle: null, completedToday: 0, sessionCount: 0,
      accumulatedMinutes: 3,
    };
    render(<DashboardPanel {...makeProps({ pomodoro })} />);
    expect(screen.getByText('+3 XP')).toBeInTheDocument();
  });

  it('hides accumulated XP counter when RPG mode is off', () => {
    localStorage.setItem(RPG_KEY, '0');
    const pomodoro: PomodoroState = {
      phase: 'work', isRunning: true, secondsLeft: 1500,
      taskId: null, taskTitle: null, completedToday: 0, sessionCount: 0,
      accumulatedMinutes: 3,
    };
    render(<DashboardPanel {...makeProps({ pomodoro })} />);
    expect(screen.queryByText('+3 XP')).not.toBeInTheDocument();
  });
});
