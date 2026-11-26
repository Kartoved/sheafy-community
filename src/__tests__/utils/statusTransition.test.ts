import { describe, it, expect, beforeEach } from 'vitest';
import { applyStatusTransition } from '../../utils/statusTransition';
import { setStreakMultiplier } from '../../utils/streakBridge';

const NPUB = 'npub-test-1234';

describe('applyStatusTransition', () => {
  beforeEach(() => {
    setStreakMultiplier(0);
  });

  it('todo → done stamps completed_at, done_by and freshlyDone flag', () => {
    const prev = { status: 'todo', date: '2026-05-22', skill: { name: 'reading', xp: 10 } };
    const { props, freshlyDone } = applyStatusTransition(prev, 'done', 'todo', NPUB);

    expect(freshlyDone).toBe(true);
    expect(props.status).toBe('done');
    expect(props.done_by).toBe(NPUB);
    expect(props.completed_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(props.skill.name).toBe('reading');
  });

  it('snapshots streak multiplier into skill.streakBonus on done', () => {
    setStreakMultiplier(35);
    const prev = { status: 'todo', skill: { name: 'spec', xp: 20 } };
    const { props } = applyStatusTransition(prev, 'done', 'todo', NPUB);
    expect(props.skill.streakBonus).toBe(35);
  });

  it('does not add streakBonus when skill has no xp number', () => {
    setStreakMultiplier(50);
    const prev = { status: 'todo', skill: { name: 'x' } as any };
    const { props } = applyStatusTransition(prev, 'done', 'todo', NPUB);
    expect(props.skill.streakBonus).toBeUndefined();
  });

  it('done → done is not freshly done (re-save of same state)', () => {
    const prev = { status: 'done', completed_at: '2026-05-22', done_by: NPUB };
    const { freshlyDone } = applyStatusTransition(prev, 'done', 'done', NPUB);
    expect(freshlyDone).toBe(false);
  });

  it('done → todo strips completed_at, done_by, and streakBonus', () => {
    const prev = {
      status: 'done',
      completed_at: '2026-05-22',
      done_by: NPUB,
      skill: { name: 'reading', xp: 10, streakBonus: 25 },
    };
    const { props, freshlyDone } = applyStatusTransition(prev, 'todo', 'done', NPUB);

    expect(freshlyDone).toBe(false);
    expect(props.status).toBe('todo');
    expect(props.completed_at).toBeUndefined();
    expect(props.done_by).toBeUndefined();
    expect(props.skill.streakBonus).toBeUndefined();
    expect(props.skill.name).toBe('reading'); // skill name preserved
  });

  it('switching to "note" strips all task-only fields', () => {
    const prev = {
      status: 'todo',
      date: '2026-05-22',
      recurrence: '7',
      skill: { name: 'x', xp: 5 },
      estimate: 3,
      completed_at: '2026-05-21',
    };
    const { props } = applyStatusTransition(prev, 'note', 'todo', NPUB);

    expect(props.status).toBe('note');
    expect(props.date).toBe('');
    expect(props.recurrence).toBe('');
    expect(props.skill).toBeUndefined();
    expect(props.estimate).toBeUndefined();
    expect(props.completed_at).toBeUndefined();
    expect(props.done_by).toBeUndefined();
  });

  it('strips legacy kind field on every call', () => {
    const prev = { status: 'todo', kind: 'note' };
    const { props } = applyStatusTransition(prev, 'todo', 'todo', NPUB);
    expect(props.kind).toBeUndefined();
  });

  it('does not mutate the input props object', () => {
    const prev = { status: 'todo', skill: { name: 'x', xp: 10 } };
    const snapshot = JSON.parse(JSON.stringify(prev));
    applyStatusTransition(prev, 'done', 'todo', NPUB);
    expect(prev).toEqual(snapshot);
  });

  it('null npub still gets stored as done_by (offline / no-key edge)', () => {
    const prev = { status: 'todo' };
    const { props } = applyStatusTransition(prev, 'done', 'todo', null);
    expect(props.done_by).toBeNull();
  });

  it('doing → done is also a fresh done', () => {
    const prev = { status: 'doing' };
    const { freshlyDone } = applyStatusTransition(prev, 'done', 'doing', NPUB);
    expect(freshlyDone).toBe(true);
  });

  it('done → archived preserves nothing done-specific', () => {
    const prev = {
      status: 'done',
      completed_at: '2026-05-22',
      done_by: NPUB,
      skill: { name: 'x', xp: 5, streakBonus: 10 },
    };
    const { props } = applyStatusTransition(prev, 'archived', 'done', NPUB);
    expect(props.status).toBe('archived');
    expect(props.completed_at).toBeUndefined();
    expect(props.done_by).toBeUndefined();
    expect(props.skill.streakBonus).toBeUndefined();
  });
});
